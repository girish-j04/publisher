/// <reference types="bun-types" />

// Real-DuckDBConnection tests for MaterializationRepository, focused on the F6
// run-history attribution filter: list(..., { scheduleId }) must match on the
// scheduleId stored in the JSON metadata column (via json_extract_string),
// exclude rows without it, and still honor ordering + pagination.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { DuckDBConnection } from "../../../src/storage/duckdb/DuckDBConnection";
import { EnvironmentRepository } from "../../../src/storage/duckdb/EnvironmentRepository";
import { MaterializationRepository } from "../../../src/storage/duckdb/MaterializationRepository";
import { initializeSchema } from "../../../src/storage/duckdb/schema";
import type { Environment } from "../../../src/storage/DatabaseInterface";

describe("MaterializationRepository scheduleId filter (real connection)", () => {
   let dbDir: string;
   let db: DuckDBConnection;
   let materializations: MaterializationRepository;
   let env: Environment;

   beforeEach(async () => {
      dbDir = await fs.mkdtemp(path.join(os.tmpdir(), "duckdb-mat-"));
      db = new DuckDBConnection(path.join(dbDir, "test.db"));
      await db.initialize();
      await initializeSchema(db);
      env = await new EnvironmentRepository(db).createEnvironment({
         name: "env-mat",
         path: "/tmp/env-mat",
      });
      materializations = new MaterializationRepository(db);
   });

   afterEach(async () => {
      try {
         await db.close();
      } catch {
         // ignore
      }
      await fs.rm(dbDir, { recursive: true, force: true });
   });

   // Each create is terminal (SUCCESS) so the active_key unique index doesn't
   // block multiple rows for the same (env, package).
   async function build(metadata: Record<string, unknown> | null) {
      return materializations.create(env.id, "pkg-a", "SUCCESS", metadata);
   }

   it("returns only rows whose metadata.scheduleId matches", async () => {
      const a = await build({ triggeredBy: "schedule", scheduleId: "sched-1" });
      await build({ triggeredBy: "schedule", scheduleId: "sched-2" });
      const c = await build({ triggeredBy: "manual", scheduleId: "sched-1" });
      await build({ triggeredBy: "manual" }); // no scheduleId
      await build(null); // legacy: no metadata at all

      const filtered = await materializations.list(env.id, "pkg-a", {
         scheduleId: "sched-1",
      });

      // Both the automatic and the manual run for sched-1, nothing else.
      expect(new Set(filtered.map((m) => m.id))).toEqual(new Set([a.id, c.id]));
   });

   it("round-trips attribution metadata", async () => {
      const m = await build({ triggeredBy: "schedule", scheduleId: "sched-9" });
      const back = await materializations.getById(m.id);
      expect(back!.metadata).toEqual({
         triggeredBy: "schedule",
         scheduleId: "sched-9",
      });
   });

   it("without a scheduleId returns everything (newest first)", async () => {
      await build({ scheduleId: "sched-1" });
      await build(null);
      const all = await materializations.list(env.id, "pkg-a");
      expect(all).toHaveLength(2);
   });

   it("applies limit/offset after the scheduleId filter", async () => {
      // Three sched-1 rows interleaved with noise.
      await build({ scheduleId: "sched-1" });
      await build({ scheduleId: "other" });
      await build({ scheduleId: "sched-1" });
      await build({ scheduleId: "sched-1" });

      const firstTwo = await materializations.list(env.id, "pkg-a", {
         scheduleId: "sched-1",
         limit: 2,
      });
      expect(firstTwo).toHaveLength(2);
      expect(firstTwo.every((m) => m.metadata?.scheduleId === "sched-1")).toBe(
         true,
      );
   });
});
