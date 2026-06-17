/// <reference types="bun-types" />

// End-to-end proof of the *automatic* firing path: a schedule created over REST
// is fired by the real ScheduleTicker (driven one deterministic tick, rather
// than waiting on the interval) and produces a real materialization through the
// running server. This is the one seam the other suites don't cover — the
// lifecycle E2E exercises manual run-now, the unit/duckdb ticker tests use a
// fake materializer. Here the whole chain runs: REST create -> DB -> ticker ->
// real build -> attribution + run-history + nextRunAt advance.

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import path from "path";
import { fileURLToPath } from "url";
import { RestE2EEnv, startRestE2E } from "../../harness/rest_e2e";
// The live ticker constructed in src/server (same cached module the harness
// boots), so driving tick() here fires schedules the REST calls just created.
import { scheduleTicker } from "../../../src/server";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROJECT_NAME = "schedule-autofire-project";
const PACKAGE_NAME = "persist-test";
const ENV_API = `/api/v0/environments/${PROJECT_NAME}`;
const PKG_API = `${ENV_API}/packages/${PACKAGE_NAME}`;

describe("Schedule autofire via ticker (E2E)", () => {
   let env: (RestE2EEnv & { stop(): Promise<void> }) | null = null;
   let baseUrl: string;

   beforeAll(async () => {
      env = await startRestE2E();
      baseUrl = env.baseUrl;

      try {
         await fetch(`${baseUrl}${ENV_API}`, { method: "DELETE" });
      } catch {
         // nothing to clean up
      }

      const fixtureDir = path.resolve(__dirname, "../../fixtures/persist-test");
      const createRes = await fetch(`${baseUrl}/api/v0/environments`, {
         method: "POST",
         headers: { "Content-Type": "application/json" },
         body: JSON.stringify({
            name: PROJECT_NAME,
            packages: [{ name: PACKAGE_NAME, location: fixtureDir }],
            connections: [],
         }),
      });
      if (!createRes.ok) {
         throw new Error(
            `Failed to create test project (${createRes.status}): ${await createRes.text()}`,
         );
      }

      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
         const res = await fetch(`${baseUrl}${PKG_API}`);
         if (res.ok) break;
         await new Promise((r) => setTimeout(r, 500));
      }
   });

   afterAll(async () => {
      if (baseUrl) {
         try {
            await fetch(`${baseUrl}${ENV_API}`, { method: "DELETE" });
         } catch {
            // best-effort cleanup
         }
      }
      await env?.stop();
      env = null;
   });

   function schedulesUrl(p = ""): string {
      return `${baseUrl}${ENV_API}/schedules${p}`;
   }
   function pkgUrl(p: string): string {
      return `${baseUrl}${PKG_API}${p}`;
   }

   async function getJson(url: string): Promise<Record<string, unknown>> {
      const res = await fetch(url);
      expect(res.status).toBe(200);
      return (await res.json()) as Record<string, unknown>;
   }

   async function pollTerminal(
      id: string,
      timeoutMs = 30_000,
   ): Promise<Record<string, unknown>> {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
         const data = await getJson(pkgUrl(`/materializations/${id}`));
         if (["SUCCESS", "FAILED", "CANCELLED"].includes(data.status as string))
            return data;
         await new Promise((r) => setTimeout(r, 500));
      }
      throw new Error(`Materialization ${id} did not reach terminal state`);
   }

   it(
      "fires a due schedule through the ticker into a real materialization",
      async () => {
         // 1. Create an enabled schedule via REST. The service computes its
         //    nextRunAt as the next future occurrence.
         const createRes = await fetch(schedulesUrl(), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
               name: "autofire",
               packageName: PACKAGE_NAME,
               cron: "0 0 * * *",
               action: { type: "materialize", autoLoadManifest: true },
            }),
         });
         expect(createRes.status).toBe(201);
         const created = (await createRes.json()) as Record<string, unknown>;
         const scheduleId = created.id as string;
         const originalNextRun = created.nextRunAt as string;
         expect(originalNextRun).not.toBeNull();

         // 2. Drive ONE tick with a clock just past nextRunAt so the schedule
         //    is due. Deterministic — no waiting on the real interval.
         const fireAt = new Date(Date.parse(originalNextRun) + 1000);
         await scheduleTicker.tick(fireAt);

         // 3. The ticker recorded the dispatch on the schedule and advanced its
         //    next run (run-once, no backfill) — all without a manual call.
         const afterFire = await getJson(schedulesUrl(`/${scheduleId}`));
         expect(afterFire.lastRunStatus).toBe("SUCCESS");
         expect(afterFire.lastMaterializationId).not.toBeNull();
         expect(afterFire.nextRunAt).not.toBe(originalNextRun);
         expect(Date.parse(afterFire.nextRunAt as string)).toBeGreaterThan(
            fireAt.getTime(),
         );

         const materializationId = afterFire.lastMaterializationId as string;

         // 4. The real build runs to completion in the background.
         const terminal = await pollTerminal(materializationId);
         expect(terminal.status).toBe("SUCCESS");

         // 5. Attribution: an automatic run is "schedule" + carries the id.
         const meta = terminal.metadata as Record<string, unknown>;
         expect(meta.triggeredBy).toBe("schedule");
         expect(meta.scheduleId).toBe(scheduleId);

         // 6. It surfaces in the package's run history filtered by schedule.
         const history = (await (
            await fetch(pkgUrl(`/materializations?scheduleId=${scheduleId}`))
         ).json()) as Record<string, unknown>[];
         expect(history.some((m) => m.id === materializationId)).toBe(true);

         // Cleanup.
         await fetch(pkgUrl(`/materializations/${materializationId}`), {
            method: "DELETE",
         });
         await fetch(schedulesUrl(`/${scheduleId}`), { method: "DELETE" });
      },
      { timeout: 60_000 },
   );
});
