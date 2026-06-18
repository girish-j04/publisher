/// <reference types="bun-types" />

// Round-trip tests for ScheduleRepository against a REAL DuckDBConnection
// (no mocks), mirroring repositories.test.ts. Guards the storage-layer
// behaviors the scheduler depends on: parameterized writes, JSON round-trip of
// `action`, BOOLEAN `enabled`, TIMESTAMP -> Date mapping, the (env, package,
// name) unique constraint, and the `listDue` selection predicate.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { DuckDBConnection } from "../../../src/storage/duckdb/DuckDBConnection";
import { EnvironmentRepository } from "../../../src/storage/duckdb/EnvironmentRepository";
import {
   DuplicateScheduleNameError,
   ScheduleRepository,
} from "../../../src/storage/duckdb/ScheduleRepository";
import { initializeSchema } from "../../../src/storage/duckdb/schema";
import type {
   CreateScheduleInput,
   Environment,
} from "../../../src/storage/DatabaseInterface";

describe("ScheduleRepository (real connection)", () => {
   let dbDir: string;
   let db: DuckDBConnection;
   let environments: EnvironmentRepository;
   let schedules: ScheduleRepository;
   let env: Environment;

   const baseInput = (
      overrides: Partial<CreateScheduleInput> = {},
   ): CreateScheduleInput => ({
      environmentId: env.id,
      packageName: "pkg-a",
      name: "nightly",
      cron: "0 2 * * *",
      timezone: "America/New_York",
      enabled: true,
      action: { type: "materialize", forceRefresh: true },
      nextRunAt: new Date("2026-01-01T07:00:00.000Z"),
      ...overrides,
   });

   beforeEach(async () => {
      dbDir = await fs.mkdtemp(path.join(os.tmpdir(), "duckdb-sched-"));
      db = new DuckDBConnection(path.join(dbDir, "test.db"));
      await db.initialize();
      await initializeSchema(db);
      environments = new EnvironmentRepository(db);
      schedules = new ScheduleRepository(db);
      env = await environments.createEnvironment({
         name: "env-sched",
         path: "/tmp/env-sched",
      });
   });

   afterEach(async () => {
      try {
         await db.close();
      } catch {
         // ignore
      }
      await fs.rm(dbDir, { recursive: true, force: true });
   });

   it("creates and reads back a schedule with all fields", async () => {
      const created = await schedules.create(baseInput());

      expect(created.id).toBeTruthy();
      expect(created.createdAt).toBeInstanceOf(Date);

      const byId = await schedules.getById(created.id);
      expect(byId).not.toBeNull();
      expect(byId!.name).toBe("nightly");
      expect(byId!.cron).toBe("0 2 * * *");
      expect(byId!.timezone).toBe("America/New_York");
      expect(byId!.enabled).toBe(true);
      // action survives the JSON round-trip
      expect(byId!.action).toEqual({ type: "materialize", forceRefresh: true });
      // nextRunAt round-trips to a Date
      expect(byId!.nextRunAt).toBeInstanceOf(Date);
      expect(byId!.nextRunAt!.toISOString()).toBe("2026-01-01T07:00:00.000Z");
      // unset run-tracking fields are null
      expect(byId!.lastRunAt).toBeNull();
      expect(byId!.lastRunStatus).toBeNull();
      expect(byId!.lastMaterializationId).toBeNull();
      // TIMESTAMP columns come back as Date
      expect(byId!.createdAt).toBeInstanceOf(Date);
      expect(byId!.updatedAt).toBeInstanceOf(Date);
   });

   it("supports a null nextRunAt", async () => {
      const created = await schedules.create(baseInput({ nextRunAt: null }));
      const byId = await schedules.getById(created.id);
      expect(byId!.nextRunAt).toBeNull();
   });

   it("looks up by name and returns null for a miss", async () => {
      await schedules.create(baseInput());
      const hit = await schedules.getByName(env.id, "nightly");
      expect(hit?.name).toBe("nightly");
      expect(await schedules.getByName(env.id, "nope")).toBeNull();
   });

   it("enforces unique (env, name) across the whole environment", async () => {
      await schedules.create(baseInput());

      await expect(schedules.create(baseInput())).rejects.toBeInstanceOf(
         DuplicateScheduleNameError,
      );

      // Env-scoped: the same name targeting a different package also collides.
      await expect(
         schedules.create(baseInput({ packageName: "pkg-b" })),
      ).rejects.toBeInstanceOf(DuplicateScheduleNameError);

      // A different name is fine, even targeting the same package.
      const other = await schedules.create(baseInput({ name: "weekly" }));
      expect(other.id).toBeTruthy();
   });

   it("applies a partial update and bumps updated_at", async () => {
      const created = await schedules.create(baseInput());

      const updated = await schedules.update(created.id, {
         cron: "*/15 * * * *",
         enabled: false,
         action: { type: "materialize", autoLoadManifest: true },
      });

      expect(updated.cron).toBe("*/15 * * * *");
      expect(updated.enabled).toBe(false);
      expect(updated.action).toEqual({
         type: "materialize",
         autoLoadManifest: true,
      });
      // untouched fields are intact
      expect(updated.timezone).toBe("America/New_York");
      expect(updated.name).toBe("nightly");
      expect(updated.updatedAt.getTime()).toBeGreaterThanOrEqual(
         created.updatedAt.getTime(),
      );
   });

   it("retargets the schedule to a different package", async () => {
      const created = await schedules.create(baseInput());
      const updated = await schedules.update(created.id, {
         packageName: "pkg-b",
      });
      expect(updated.packageName).toBe("pkg-b");
   });

   it("records a run outcome and advances nextRunAt", async () => {
      const created = await schedules.create(baseInput());

      const ranAt = new Date("2026-01-01T07:00:01.000Z");
      const next = new Date("2026-01-02T07:00:00.000Z");
      const updated = await schedules.update(created.id, {
         lastRunAt: ranAt,
         lastRunStatus: "SUCCESS",
         lastMaterializationId: "mat-123",
         nextRunAt: next,
      });

      expect(updated.lastRunAt!.toISOString()).toBe(ranAt.toISOString());
      expect(updated.lastRunStatus).toBe("SUCCESS");
      expect(updated.lastMaterializationId).toBe("mat-123");
      expect(updated.nextRunAt!.toISOString()).toBe(next.toISOString());
   });

   it("listDue returns only enabled, due, non-null schedules ordered ascending", async () => {
      const now = new Date("2026-03-10T12:00:00.000Z");

      const dueEarly = await schedules.create(
         baseInput({
            name: "due-early",
            nextRunAt: new Date("2026-03-10T11:00:00.000Z"),
         }),
      );
      const dueLate = await schedules.create(
         baseInput({
            name: "due-late",
            nextRunAt: new Date("2026-03-10T11:59:00.000Z"),
         }),
      );
      // not due yet
      await schedules.create(
         baseInput({
            name: "future",
            nextRunAt: new Date("2026-03-10T13:00:00.000Z"),
         }),
      );
      // disabled, even though due
      await schedules.create(
         baseInput({
            name: "disabled",
            enabled: false,
            nextRunAt: new Date("2026-03-10T10:00:00.000Z"),
         }),
      );
      // no next run scheduled
      await schedules.create(baseInput({ name: "paused", nextRunAt: null }));

      const due = await schedules.listDue(now);
      expect(due.map((s) => s.name)).toEqual(["due-early", "due-late"]);
      expect(due[0].id).toBe(dueEarly.id);
      expect(due[1].id).toBe(dueLate.id);

      // limit is honored
      const limited = await schedules.listDue(now, 1);
      expect(limited.map((s) => s.name)).toEqual(["due-early"]);
   });

   it("lists all schedules in the environment with pagination", async () => {
      await schedules.create(baseInput({ name: "s1" }));
      await schedules.create(baseInput({ name: "s2" }));
      await schedules.create(baseInput({ packageName: "pkg-b", name: "s3" }));

      const all = await schedules.list(env.id);
      expect(all.map((s) => s.name).sort()).toEqual(["s1", "s2", "s3"]);

      const firstPage = await schedules.list(env.id, { limit: 1 });
      expect(firstPage).toHaveLength(1);
   });

   it("deletes by id, by package target, and by environment", async () => {
      const a = await schedules.create(baseInput({ name: "a" }));
      await schedules.create(baseInput({ name: "b" })); // targets pkg-a
      await schedules.create(baseInput({ packageName: "pkg-b", name: "c" }));

      await schedules.deleteById(a.id);
      expect(await schedules.getById(a.id)).toBeNull();

      // deleteByPackage removes schedules whose TARGET is pkg-a, leaving pkg-b.
      await schedules.deleteByPackage(env.id, "pkg-a");
      const remaining = await schedules.list(env.id);
      expect(remaining.map((s) => s.name)).toEqual(["c"]);

      await schedules.deleteByEnvironmentId(env.id);
      expect(await schedules.list(env.id)).toEqual([]);
   });
});
