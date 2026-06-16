/// <reference types="bun-types" />

// End-to-end tick against a REAL DuckDB-backed repository, with a fake
// materialization service so no actual build runs. Exercises the full F5 path:
// listDueSchedules (real SQL) -> fireDueSchedule (env-name resolution + dispatch
// + nextRunAt advance, persisted) -> ScheduleTicker batching. Complements the
// mock-based ScheduleService/ScheduleTicker specs by proving the SQL and the
// persisted advance line up.

import { beforeEach, afterEach, describe, expect, it } from "bun:test";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { DuckDBConnection } from "../../../src/storage/duckdb/DuckDBConnection";
import { DuckDBRepository } from "../../../src/storage/duckdb/DuckDBRepository";
import { initializeSchema } from "../../../src/storage/duckdb/schema";
import { ScheduleService } from "../../../src/service/schedule_service";
import { ScheduleTicker } from "../../../src/service/schedule_ticker";
import type { EnvironmentStore } from "../../../src/service/environment_store";
import type { MaterializationService } from "../../../src/service/materialization_service";
import type {
   Environment,
   Materialization,
} from "../../../src/storage/DatabaseInterface";

describe("ScheduleTicker (real DuckDB)", () => {
   let dbDir: string;
   let db: DuckDBConnection;
   let repo: DuckDBRepository;
   let env: Environment;
   let service: ScheduleService;
   let ticker: ScheduleTicker;
   let dispatched: Array<{ environmentName: string; packageName: string }>;

   function fakeMaterialization(
      overrides: Partial<Materialization> = {},
   ): Materialization {
      return {
         id: "mat-1",
         environmentId: env.id,
         packageName: "pkg-a",
         status: "PENDING",
         startedAt: null,
         completedAt: null,
         error: null,
         metadata: null,
         createdAt: new Date(),
         updatedAt: new Date(),
         ...overrides,
      };
   }

   beforeEach(async () => {
      dbDir = await fs.mkdtemp(path.join(os.tmpdir(), "duckdb-ticker-"));
      db = new DuckDBConnection(path.join(dbDir, "test.db"));
      await db.initialize();
      await initializeSchema(db);
      repo = new DuckDBRepository(db);
      env = await repo.createEnvironment({
         name: "env-tick",
         path: "/tmp/env-tick",
      });

      dispatched = [];
      // Fake materialization service: record the dispatch, no real build.
      const materializationService = {
         createMaterialization: async (
            environmentName: string,
            packageName: string,
         ) => {
            dispatched.push({ environmentName, packageName });
            return fakeMaterialization({ packageName, status: "PENDING" });
         },
         startMaterialization: async () =>
            fakeMaterialization({ status: "RUNNING" }),
      } as unknown as MaterializationService;

      // Minimal EnvironmentStore surface the ticker path actually touches.
      const environmentStore = {
         storageManager: { getRepository: () => repo },
         publisherConfigIsFrozen: false,
      } as unknown as EnvironmentStore;

      service = new ScheduleService(environmentStore, materializationService);
      ticker = new ScheduleTicker(service, { intervalMs: 60_000 });
   });

   afterEach(async () => {
      ticker.stop();
      try {
         await db.close();
      } catch {
         // ignore
      }
      await fs.rm(dbDir, { recursive: true, force: true });
   });

   it("fires a due schedule and persists the advanced nextRunAt", async () => {
      const now = new Date("2026-03-10T12:00:00.000Z");
      const due = await repo.createSchedule({
         environmentId: env.id,
         packageName: "pkg-a",
         name: "due",
         cron: "*/5 * * * *",
         timezone: "UTC",
         enabled: true,
         action: { type: "materialize" },
         nextRunAt: new Date("2026-03-10T08:00:00.000Z"), // hours overdue
      });

      await ticker.tick(now);

      // Dispatched against the resolved env name + target package.
      expect(dispatched).toEqual([
         { environmentName: "env-tick", packageName: "pkg-a" },
      ]);

      // nextRunAt advanced to the next occurrence after now (no backfill), and
      // the run outcome was recorded — all persisted in the real DB.
      const after = await repo.getScheduleById(due.id);
      expect(after!.nextRunAt!.toISOString()).toBe("2026-03-10T12:05:00.000Z");
      expect(after!.lastRunStatus).toBe("SUCCESS");
      expect(after!.lastRunAt).not.toBeNull();
   });

   it("ignores schedules that are not yet due", async () => {
      const now = new Date("2026-03-10T12:00:00.000Z");
      const future = await repo.createSchedule({
         environmentId: env.id,
         packageName: "pkg-a",
         name: "future",
         cron: "0 0 * * *",
         timezone: "UTC",
         enabled: true,
         action: { type: "materialize" },
         nextRunAt: new Date("2026-03-11T00:00:00.000Z"),
      });

      await ticker.tick(now);

      expect(dispatched).toEqual([]);
      const after = await repo.getScheduleById(future.id);
      // Untouched.
      expect(after!.nextRunAt!.toISOString()).toBe("2026-03-11T00:00:00.000Z");
      expect(after!.lastRunStatus).toBeNull();
   });

   it("does not re-fire on the next tick once advanced past now", async () => {
      const now = new Date("2026-03-10T12:00:00.000Z");
      await repo.createSchedule({
         environmentId: env.id,
         packageName: "pkg-a",
         name: "once",
         cron: "*/5 * * * *",
         timezone: "UTC",
         enabled: true,
         action: { type: "materialize" },
         nextRunAt: new Date("2026-03-10T08:00:00.000Z"),
      });

      await ticker.tick(now); // fires once, advances to 12:05
      await ticker.tick(now); // same instant: no longer due

      expect(dispatched).toHaveLength(1);
   });
});
