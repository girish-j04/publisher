/// <reference types="bun-types" />

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import path from "path";
import { fileURLToPath } from "url";
import { RestE2EEnv, startRestE2E } from "../../harness/rest_e2e";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROJECT_NAME = "schedule-test-project";
const PACKAGE_NAME = "persist-test";
const ENV_API = `/api/v0/environments/${PROJECT_NAME}`;
const PKG_API = `${ENV_API}/packages/${PACKAGE_NAME}`;

describe("Schedule REST API (E2E)", () => {
   let env: (RestE2EEnv & { stop(): Promise<void> }) | null = null;
   let baseUrl: string;

   beforeAll(async () => {
      env = await startRestE2E();
      baseUrl = env.baseUrl;

      // Best-effort: remove any leftover from a previous interrupted run so
      // the create below starts from a clean slate.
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
         const body = await createRes.text();
         throw new Error(
            `Failed to create test project (${createRes.status}): ${body}`,
         );
      }

      // Wait for the package to finish loading.
      const deadline = Date.now() + 30_000;
      let pkgReady = false;
      while (!pkgReady && Date.now() < deadline) {
         try {
            const res = await fetch(`${baseUrl}${PKG_API}`);
            if (res.ok) {
               pkgReady = true;
               break;
            }
         } catch {
            // not ready yet
         }
         await new Promise((r) => setTimeout(r, 500));
      }
      if (!pkgReady) {
         throw new Error("Test package did not become available in time");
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

   // ── helpers ──────────────────────────────────────────────────────

   /** Environment-scoped schedule endpoint. */
   function schedulesUrl(p = ""): string {
      return `${baseUrl}${ENV_API}/schedules${p}`;
   }

   /** Package-scoped endpoint (materializations live under the package). */
   function pkgUrl(p: string): string {
      return `${baseUrl}${PKG_API}${p}`;
   }

   /** Create a schedule; injects the target packageName unless overridden. */
   async function createSchedule(
      body: Record<string, unknown>,
   ): Promise<Response> {
      return fetch(schedulesUrl(), {
         method: "POST",
         headers: { "Content-Type": "application/json" },
         body: JSON.stringify({ packageName: PACKAGE_NAME, ...body }),
      });
   }

   async function pollMaterializationTerminal(
      id: string,
      timeoutMs = 30_000,
   ): Promise<Record<string, unknown>> {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
         const res = await fetch(pkgUrl(`/materializations/${id}`));
         expect(res.status).toBe(200);
         const data = (await res.json()) as Record<string, unknown>;
         if (
            ["SUCCESS", "FAILED", "CANCELLED"].includes(data.status as string)
         ) {
            return data;
         }
         await new Promise((r) => setTimeout(r, 500));
      }
      throw new Error(`Materialization ${id} did not reach terminal state`);
   }

   // ── Group A: CRUD lifecycle ───────────────────────────────────────

   describe("CRUD lifecycle", () => {
      let scheduleId: string;

      it("creates an enabled schedule with a computed nextRunAt", async () => {
         const res = await createSchedule({
            name: "nightly",
            cron: "0 2 * * *",
            timezone: "America/New_York",
         });
         expect(res.status).toBe(201);
         const created = (await res.json()) as Record<string, unknown>;
         expect(created.id).toBeDefined();
         expect(created.name).toBe("nightly");
         expect(created.packageName).toBe(PACKAGE_NAME);
         expect(created.enabled).toBe(true);
         expect(created.nextRunAt).not.toBeNull();
         expect(created.action).toEqual({ type: "materialize" });
         scheduleId = created.id as string;
      });

      it("lists the schedule at the environment level", async () => {
         const res = await fetch(schedulesUrl());
         expect(res.status).toBe(200);
         const list = (await res.json()) as Record<string, unknown>[];
         expect(list.some((s) => s.id === scheduleId)).toBe(true);
      });

      it("gets the schedule by id", async () => {
         const res = await fetch(schedulesUrl(`/${scheduleId}`));
         expect(res.status).toBe(200);
         const got = (await res.json()) as Record<string, unknown>;
         expect(got.name).toBe("nightly");
      });

      it("recomputes nextRunAt when the cron changes", async () => {
         const before = (await (
            await fetch(schedulesUrl(`/${scheduleId}`))
         ).json()) as Record<string, unknown>;

         const res = await fetch(schedulesUrl(`/${scheduleId}`), {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cron: "*/5 * * * *" }),
         });
         expect(res.status).toBe(200);
         const updated = (await res.json()) as Record<string, unknown>;
         expect(updated.cron).toBe("*/5 * * * *");
         expect(updated.nextRunAt).not.toBe(before.nextRunAt);
      });

      it("nulls nextRunAt when disabled", async () => {
         const res = await fetch(schedulesUrl(`/${scheduleId}`), {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ enabled: false }),
         });
         expect(res.status).toBe(200);
         const updated = (await res.json()) as Record<string, unknown>;
         expect(updated.enabled).toBe(false);
         expect(updated.nextRunAt).toBeNull();
      });

      it("deletes the schedule", async () => {
         const res = await fetch(schedulesUrl(`/${scheduleId}`), {
            method: "DELETE",
         });
         expect(res.status).toBe(204);

         const getRes = await fetch(schedulesUrl(`/${scheduleId}`));
         expect(getRes.status).toBe(404);
      });
   });

   // ── Group B: Validation & error cases ─────────────────────────────

   describe("validation and errors", () => {
      it("rejects an invalid cron with 400", async () => {
         const res = await createSchedule({
            name: "bad-cron",
            cron: "99 99 * * *",
         });
         expect(res.status).toBe(400);
      });

      it("rejects an invalid timezone with 400", async () => {
         const res = await createSchedule({
            name: "bad-tz",
            cron: "0 0 * * *",
            timezone: "Not/AZone",
         });
         expect(res.status).toBe(400);
      });

      it("rejects a missing name with 400", async () => {
         const res = await createSchedule({ cron: "0 0 * * *" });
         expect(res.status).toBe(400);
      });

      it("rejects a missing packageName with 400", async () => {
         // Bypass the helper so packageName is genuinely absent.
         const res = await fetch(schedulesUrl(), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: "no-target", cron: "0 0 * * *" }),
         });
         expect(res.status).toBe(400);
      });

      it("rejects a non-existent target package with 404", async () => {
         const res = await createSchedule({
            name: "ghost-target",
            packageName: "does-not-exist",
            cron: "0 0 * * *",
         });
         expect(res.status).toBe(404);
      });

      it("rejects a duplicate name with 409", async () => {
         const first = await createSchedule({
            name: "dup",
            cron: "0 0 * * *",
         });
         expect(first.status).toBe(201);
         const firstId = ((await first.json()) as Record<string, unknown>)
            .id as string;

         const second = await createSchedule({
            name: "dup",
            cron: "0 0 * * *",
         });
         expect(second.status).toBe(409);

         await fetch(schedulesUrl(`/${firstId}`), { method: "DELETE" });
      });

      it("returns 404 for a non-existent schedule", async () => {
         const res = await fetch(schedulesUrl("/non-existent-id-12345"));
         expect(res.status).toBe(404);
      });

      it("rejects an unsupported action with 400", async () => {
         const create = await createSchedule({
            name: "action-test",
            cron: "0 0 * * *",
         });
         const id = ((await create.json()) as Record<string, unknown>)
            .id as string;

         const res = await fetch(schedulesUrl(`/${id}?action=bogus`), {
            method: "POST",
         });
         expect(res.status).toBe(400);

         await fetch(schedulesUrl(`/${id}`), { method: "DELETE" });
      });
   });

   // ── Group C: Run now ──────────────────────────────────────────────

   describe("run now", () => {
      it(
         "dispatches a materialization and records the run on the schedule",
         async () => {
            const create = await createSchedule({
               name: "run-now",
               cron: "0 0 * * *",
               action: { type: "materialize", autoLoadManifest: true },
            });
            expect(create.status).toBe(201);
            const scheduleId = (
               (await create.json()) as Record<string, unknown>
            ).id as string;

            // Trigger a run; returns the started materialization (202).
            const runRes = await fetch(
               schedulesUrl(`/${scheduleId}?action=run`),
               { method: "POST" },
            );
            expect(runRes.status).toBe(202);
            const materialization = (await runRes.json()) as Record<
               string,
               unknown
            >;
            expect(materialization.id).toBeDefined();
            expect(materialization.status).toBe("RUNNING");
            // Attribution (F6): a manual run-now is "manual" but carries the
            // originating schedule id.
            const meta = materialization.metadata as Record<string, unknown>;
            expect(meta.triggeredBy).toBe("manual");
            expect(meta.scheduleId).toBe(scheduleId);

            // Run-history filter: the package's materializations filtered by
            // this scheduleId include the run; a bogus id matches nothing.
            const filtered = (await (
               await fetch(pkgUrl(`/materializations?scheduleId=${scheduleId}`))
            ).json()) as Record<string, unknown>[];
            expect(filtered.some((m) => m.id === materialization.id)).toBe(
               true,
            );

            const none = (await (
               await fetch(
                  pkgUrl(`/materializations?scheduleId=does-not-exist`),
               )
            ).json()) as Record<string, unknown>[];
            expect(none).toHaveLength(0);

            // Let the build finish so it doesn't block teardown.
            const terminal = await pollMaterializationTerminal(
               materialization.id as string,
            );
            expect(terminal.status).toBe("SUCCESS");

            // The schedule records the dispatch outcome.
            const after = (await (
               await fetch(schedulesUrl(`/${scheduleId}`))
            ).json()) as Record<string, unknown>;
            expect(after.lastRunStatus).toBe("SUCCESS");
            expect(after.lastMaterializationId).toBe(materialization.id);
            expect(after.lastRunAt).not.toBeNull();

            // Clean up the materialization + schedule.
            await fetch(pkgUrl(`/materializations/${materialization.id}`), {
               method: "DELETE",
            });
            await fetch(schedulesUrl(`/${scheduleId}`), { method: "DELETE" });
         },
         { timeout: 60_000 },
      );
   });
});
