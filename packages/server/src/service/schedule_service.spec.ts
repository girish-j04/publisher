import { beforeEach, describe, expect, it } from "bun:test";
import * as sinon from "sinon";
import {
   BadRequestError,
   EnvironmentNotFoundError,
   FrozenConfigError,
   MaterializationConflictError,
   ScheduleConflictError,
   ScheduleNotFoundError,
} from "../errors";
import {
   Materialization,
   ResourceRepository,
   Schedule,
} from "../storage/DatabaseInterface";
import { DuplicateScheduleNameError } from "../storage/duckdb/ScheduleRepository";
import { EnvironmentStore } from "./environment_store";
import { MaterializationService } from "./materialization_service";
import { ScheduleService } from "./schedule_service";

function makeSchedule(overrides: Partial<Schedule> = {}): Schedule {
   return {
      id: "sched-1",
      environmentId: "proj-1",
      packageName: "pkg",
      name: "nightly",
      cron: "0 2 * * *",
      timezone: "America/New_York",
      enabled: true,
      action: { type: "materialize" },
      nextRunAt: new Date("2026-01-02T07:00:00.000Z"),
      lastRunAt: null,
      lastRunStatus: null,
      lastMaterializationId: null,
      createdAt: new Date("2026-01-01"),
      updatedAt: new Date("2026-01-01"),
      ...overrides,
   };
}

function makeMaterialization(
   overrides: Partial<Materialization> = {},
): Materialization {
   return {
      id: "mat-1",
      environmentId: "proj-1",
      packageName: "pkg",
      status: "RUNNING",
      startedAt: new Date(),
      completedAt: null,
      error: null,
      metadata: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...overrides,
   };
}

type MockRepo = sinon.SinonStubbedInstance<ResourceRepository>;

function createMocks() {
   const sandbox = sinon.createSandbox();

   const repository: MockRepo = {
      listEnvironments: sandbox.stub(),
      getEnvironmentById: sandbox.stub(),
      getEnvironmentByName: sandbox.stub(),
      createEnvironment: sandbox.stub(),
      updateEnvironment: sandbox.stub(),
      deleteEnvironment: sandbox.stub(),
      listPackages: sandbox.stub(),
      getPackageById: sandbox.stub(),
      getPackageByName: sandbox.stub(),
      createPackage: sandbox.stub(),
      updatePackage: sandbox.stub(),
      deletePackage: sandbox.stub(),
      listConnections: sandbox.stub(),
      getConnectionById: sandbox.stub(),
      getConnectionByName: sandbox.stub(),
      createConnection: sandbox.stub(),
      updateConnection: sandbox.stub(),
      deleteConnection: sandbox.stub(),
      listMaterializations: sandbox.stub(),
      getMaterializationById: sandbox.stub(),
      getActiveMaterialization: sandbox.stub(),
      createMaterialization: sandbox.stub(),
      updateMaterialization: sandbox.stub(),
      deleteMaterialization: sandbox.stub(),
      listSchedules: sandbox.stub(),
      getScheduleById: sandbox.stub(),
      getScheduleByName: sandbox.stub(),
      listDueSchedules: sandbox.stub(),
      createSchedule: sandbox.stub(),
      updateSchedule: sandbox.stub(),
      deleteSchedule: sandbox.stub(),
      listManifestEntries: sandbox.stub(),
      upsertManifestEntry: sandbox.stub(),
      deleteManifestEntry: sandbox.stub(),
   } as unknown as MockRepo;

   const storageManager = {
      getRepository: () => repository,
      getManifestStore: sandbox.stub(),
   };

   const getPackage = sandbox.stub().resolves({});
   const environmentStore = {
      storageManager,
      publisherConfigIsFrozen: false,
      getEnvironment: sandbox.stub().resolves({ getPackage }),
   } as unknown as EnvironmentStore & { publisherConfigIsFrozen: boolean };

   const materializationService = {
      createMaterialization: sandbox.stub(),
      startMaterialization: sandbox.stub(),
   } as unknown as sinon.SinonStubbedInstance<MaterializationService>;

   const service = new ScheduleService(
      environmentStore,
      materializationService as unknown as MaterializationService,
   );

   // Default: resolveEnvironmentId succeeds.
   repository.getEnvironmentByName.resolves({
      id: "proj-1",
      name: "my-environment",
      path: "/test",
      createdAt: new Date(),
      updatedAt: new Date(),
   });

   // create/update echo back a schedule by default.
   repository.createSchedule.callsFake(async (input) =>
      makeSchedule({ id: "sched-new", ...input }),
   );
   repository.updateSchedule.callsFake(async (id, updates) =>
      makeSchedule({ id, ...updates }),
   );

   return {
      sandbox,
      repository,
      environmentStore,
      materializationService,
      getPackage,
      service,
   };
}

describe("ScheduleService", () => {
   let ctx: ReturnType<typeof createMocks>;

   beforeEach(() => {
      ctx = createMocks();
   });

   // ==================== resolveEnvironmentId ====================

   it("throws EnvironmentNotFoundError when the environment is unknown", async () => {
      ctx.repository.getEnvironmentByName.resolves(null);

      await expect(ctx.service.listSchedules("unknown")).rejects.toThrow(
         EnvironmentNotFoundError,
      );
   });

   // ==================== QUERIES ====================

   describe("listSchedules", () => {
      it("lists schedules for the resolved environment", async () => {
         const schedules = [makeSchedule(), makeSchedule({ id: "sched-2" })];
         ctx.repository.listSchedules.resolves(schedules);

         const result = await ctx.service.listSchedules("my-environment", {
            limit: 10,
         });

         expect(result).toEqual(schedules);
         expect(
            ctx.repository.listSchedules.calledWith("proj-1", { limit: 10 }),
         ).toBe(true);
      });
   });

   describe("getSchedule", () => {
      it("returns a schedule scoped to the environment", async () => {
         const schedule = makeSchedule();
         ctx.repository.getScheduleById.resolves(schedule);

         const result = await ctx.service.getSchedule(
            "my-environment",
            "sched-1",
         );
         expect(result).toEqual(schedule);
      });

      it("throws ScheduleNotFoundError when missing", async () => {
         ctx.repository.getScheduleById.resolves(null);

         await expect(
            ctx.service.getSchedule("my-environment", "missing"),
         ).rejects.toThrow(ScheduleNotFoundError);
      });

      it("throws ScheduleNotFoundError for a different environment", async () => {
         ctx.repository.getScheduleById.resolves(
            makeSchedule({ environmentId: "other-env" }),
         );

         await expect(
            ctx.service.getSchedule("my-environment", "sched-1"),
         ).rejects.toThrow(ScheduleNotFoundError);
      });
   });

   // ==================== CREATE ====================

   describe("createSchedule", () => {
      it("computes nextRunAt for an enabled schedule and defaults action/timezone", async () => {
         const result = await ctx.service.createSchedule("my-environment", {
            name: "nightly",
            packageName: "pkg",
            cron: "0 0 * * *",
         });

         const input = ctx.repository.createSchedule.firstCall.args[0];
         expect(input.environmentId).toBe("proj-1");
         expect(input.packageName).toBe("pkg");
         expect(input.timezone).toBe("UTC");
         expect(input.enabled).toBe(true);
         expect(input.action).toEqual({ type: "materialize" });
         expect(input.nextRunAt).toBeInstanceOf(Date);
         expect(result.id).toBe("sched-new");
         // target package existence was verified
         expect(ctx.getPackage.calledWith("pkg", false)).toBe(true);
      });

      it("creates a disabled schedule with a null nextRunAt", async () => {
         await ctx.service.createSchedule("my-environment", {
            name: "paused",
            packageName: "pkg",
            cron: "0 0 * * *",
            enabled: false,
         });

         const input = ctx.repository.createSchedule.firstCall.args[0];
         expect(input.enabled).toBe(false);
         expect(input.nextRunAt).toBeNull();
      });

      it("passes action flags through", async () => {
         await ctx.service.createSchedule("my-environment", {
            name: "refresh",
            packageName: "pkg",
            cron: "0 0 * * *",
            action: { type: "materialize", forceRefresh: true },
         });

         const input = ctx.repository.createSchedule.firstCall.args[0];
         expect(input.action).toEqual({
            type: "materialize",
            forceRefresh: true,
         });
      });

      it("rejects an empty name", async () => {
         await expect(
            ctx.service.createSchedule("my-environment", {
               name: "   ",
               packageName: "pkg",
               cron: "0 0 * * *",
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("rejects a missing packageName", async () => {
         await expect(
            ctx.service.createSchedule("my-environment", {
               name: "no-target",
               packageName: "  ",
               cron: "0 0 * * *",
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("rejects an invalid cron", async () => {
         await expect(
            ctx.service.createSchedule("my-environment", {
               name: "bad",
               packageName: "pkg",
               cron: "99 99 * * *",
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("rejects an invalid timezone", async () => {
         await expect(
            ctx.service.createSchedule("my-environment", {
               name: "bad",
               packageName: "pkg",
               cron: "0 0 * * *",
               timezone: "Not/AZone",
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("rejects an unsupported action type", async () => {
         await expect(
            ctx.service.createSchedule("my-environment", {
               name: "bad",
               packageName: "pkg",
               cron: "0 0 * * *",
               action: { type: "report" } as never,
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("translates a duplicate-name collision into ScheduleConflictError", async () => {
         ctx.repository.createSchedule.rejects(
            new DuplicateScheduleNameError("proj-1", "nightly"),
         );

         await expect(
            ctx.service.createSchedule("my-environment", {
               name: "nightly",
               packageName: "pkg",
               cron: "0 0 * * *",
            }),
         ).rejects.toThrow(ScheduleConflictError);
      });

      it("refuses to create when the config is frozen", async () => {
         ctx.environmentStore.publisherConfigIsFrozen = true;

         await expect(
            ctx.service.createSchedule("my-environment", {
               name: "nightly",
               packageName: "pkg",
               cron: "0 0 * * *",
            }),
         ).rejects.toThrow(FrozenConfigError);
         expect(ctx.repository.createSchedule.called).toBe(false);
      });
   });

   // ==================== UPDATE ====================

   describe("updateSchedule", () => {
      beforeEach(() => {
         ctx.repository.getScheduleById.resolves(makeSchedule());
      });

      it("recomputes nextRunAt when the cron changes", async () => {
         await ctx.service.updateSchedule("my-environment", "sched-1", {
            cron: "*/15 * * * *",
         });

         const [, updates] = ctx.repository.updateSchedule.firstCall.args;
         expect(updates.cron).toBe("*/15 * * * *");
         expect(updates.nextRunAt).toBeInstanceOf(Date);
      });

      it("recomputes nextRunAt when the timezone changes", async () => {
         await ctx.service.updateSchedule("my-environment", "sched-1", {
            timezone: "UTC",
         });

         const [, updates] = ctx.repository.updateSchedule.firstCall.args;
         expect(updates.nextRunAt).toBeInstanceOf(Date);
      });

      it("nulls nextRunAt when the schedule is disabled", async () => {
         await ctx.service.updateSchedule("my-environment", "sched-1", {
            enabled: false,
         });

         const [, updates] = ctx.repository.updateSchedule.firstCall.args;
         expect(updates.enabled).toBe(false);
         expect(updates.nextRunAt).toBeNull();
      });

      it("recomputes nextRunAt when re-enabling a disabled schedule", async () => {
         ctx.repository.getScheduleById.resolves(
            makeSchedule({ enabled: false, nextRunAt: null }),
         );

         await ctx.service.updateSchedule("my-environment", "sched-1", {
            enabled: true,
         });

         const [, updates] = ctx.repository.updateSchedule.firstCall.args;
         expect(updates.enabled).toBe(true);
         expect(updates.nextRunAt).toBeInstanceOf(Date);
      });

      it("retargets to a different package after verifying it exists", async () => {
         await ctx.service.updateSchedule("my-environment", "sched-1", {
            packageName: "other-pkg",
         });

         const [, updates] = ctx.repository.updateSchedule.firstCall.args;
         expect(updates.packageName).toBe("other-pkg");
         expect(ctx.getPackage.calledWith("other-pkg", false)).toBe(true);
         // retarget alone doesn't shift the next firing
         expect("nextRunAt" in updates).toBe(false);
      });

      it("leaves nextRunAt untouched for a name-only edit", async () => {
         await ctx.service.updateSchedule("my-environment", "sched-1", {
            name: "renamed",
         });

         const [, updates] = ctx.repository.updateSchedule.firstCall.args;
         expect(updates.name).toBe("renamed");
         expect("nextRunAt" in updates).toBe(false);
      });

      it("rejects an empty name", async () => {
         await expect(
            ctx.service.updateSchedule("my-environment", "sched-1", {
               name: "  ",
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("rejects an invalid cron", async () => {
         await expect(
            ctx.service.updateSchedule("my-environment", "sched-1", {
               cron: "not a cron",
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("throws ScheduleNotFoundError when the schedule is missing", async () => {
         ctx.repository.getScheduleById.resolves(null);

         await expect(
            ctx.service.updateSchedule("my-environment", "missing", {
               name: "x",
            }),
         ).rejects.toThrow(ScheduleNotFoundError);
      });

      it("translates a duplicate-name collision into ScheduleConflictError", async () => {
         ctx.repository.updateSchedule.rejects(
            new DuplicateScheduleNameError("proj-1", "taken"),
         );

         await expect(
            ctx.service.updateSchedule("my-environment", "sched-1", {
               name: "taken",
            }),
         ).rejects.toThrow(ScheduleConflictError);
      });

      it("refuses to update when the config is frozen", async () => {
         ctx.environmentStore.publisherConfigIsFrozen = true;

         await expect(
            ctx.service.updateSchedule("my-environment", "sched-1", {
               name: "x",
            }),
         ).rejects.toThrow(FrozenConfigError);
         expect(ctx.repository.updateSchedule.called).toBe(false);
      });
   });

   // ==================== DELETE ====================

   describe("deleteSchedule", () => {
      it("deletes an existing schedule", async () => {
         ctx.repository.getScheduleById.resolves(makeSchedule());
         ctx.repository.deleteSchedule.resolves();

         await ctx.service.deleteSchedule("my-environment", "sched-1");

         expect(ctx.repository.deleteSchedule.calledWith("sched-1")).toBe(true);
      });

      it("throws ScheduleNotFoundError when missing", async () => {
         ctx.repository.getScheduleById.resolves(null);

         await expect(
            ctx.service.deleteSchedule("my-environment", "missing"),
         ).rejects.toThrow(ScheduleNotFoundError);
      });

      it("refuses to delete when the config is frozen", async () => {
         ctx.environmentStore.publisherConfigIsFrozen = true;

         await expect(
            ctx.service.deleteSchedule("my-environment", "sched-1"),
         ).rejects.toThrow(FrozenConfigError);
         expect(ctx.repository.deleteSchedule.called).toBe(false);
      });
   });

   // ==================== RUN NOW ====================

   describe("runScheduleNow", () => {
      it("creates + starts a materialization and records SUCCESS", async () => {
         ctx.repository.getScheduleById.resolves(
            makeSchedule({
               action: { type: "materialize", forceRefresh: true },
            }),
         );
         const created = makeMaterialization({
            id: "mat-9",
            status: "PENDING",
         });
         ctx.materializationService.createMaterialization.resolves(created);
         ctx.materializationService.startMaterialization.resolves(
            makeMaterialization({ id: "mat-9", status: "RUNNING" }),
         );

         const result = await ctx.service.runScheduleNow(
            "my-environment",
            "sched-1",
         );

         expect(result.id).toBe("mat-9");
         // action flags forwarded against the schedule's target package, plus
         // attribution: a manual run-now still carries the scheduleId.
         expect(
            ctx.materializationService.createMaterialization.calledWith(
               "my-environment",
               "pkg",
               {
                  forceRefresh: true,
                  autoLoadManifest: undefined,
                  triggeredBy: "manual",
                  scheduleId: "sched-1",
               },
            ),
         ).toBe(true);
         // recorded SUCCESS with the materialization id, untouched nextRunAt
         const [, updates] = ctx.repository.updateSchedule.firstCall.args;
         expect(updates.lastRunStatus).toBe("SUCCESS");
         expect(updates.lastMaterializationId).toBe("mat-9");
         expect(updates.lastRunAt).toBeInstanceOf(Date);
         expect("nextRunAt" in updates).toBe(false);
      });

      it("records SKIPPED and rethrows on an active-materialization conflict", async () => {
         ctx.repository.getScheduleById.resolves(makeSchedule());
         ctx.materializationService.createMaterialization.rejects(
            new MaterializationConflictError("already active"),
         );

         await expect(
            ctx.service.runScheduleNow("my-environment", "sched-1"),
         ).rejects.toThrow(MaterializationConflictError);

         const [, updates] = ctx.repository.updateSchedule.firstCall.args;
         expect(updates.lastRunStatus).toBe("SKIPPED");
         expect(updates.lastMaterializationId).toBeUndefined();
      });

      it("records FAILED and rethrows on an unexpected dispatch error", async () => {
         ctx.repository.getScheduleById.resolves(makeSchedule());
         ctx.materializationService.createMaterialization.rejects(
            new Error("boom"),
         );

         await expect(
            ctx.service.runScheduleNow("my-environment", "sched-1"),
         ).rejects.toThrow("boom");

         const [, updates] = ctx.repository.updateSchedule.firstCall.args;
         expect(updates.lastRunStatus).toBe("FAILED");
      });

      it("runs even when the config is frozen (operation, not edit)", async () => {
         ctx.environmentStore.publisherConfigIsFrozen = true;
         ctx.repository.getScheduleById.resolves(makeSchedule());
         ctx.materializationService.createMaterialization.resolves(
            makeMaterialization({ id: "mat-9", status: "PENDING" }),
         );
         ctx.materializationService.startMaterialization.resolves(
            makeMaterialization({ id: "mat-9", status: "RUNNING" }),
         );

         const result = await ctx.service.runScheduleNow(
            "my-environment",
            "sched-1",
         );
         expect(result.id).toBe("mat-9");
      });
   });

   // ==================== TICKER: listDueSchedules ====================

   describe("listDueSchedules", () => {
      it("passes through to the repository", async () => {
         const now = new Date("2026-03-10T12:00:00.000Z");
         const due = [makeSchedule()];
         ctx.repository.listDueSchedules.resolves(due);

         const result = await ctx.service.listDueSchedules(now, 50);

         expect(result).toEqual(due);
         expect(ctx.repository.listDueSchedules.calledWith(now, 50)).toBe(true);
      });
   });

   // ==================== TICKER: fireDueSchedule ====================

   describe("fireDueSchedule", () => {
      const now = new Date("2026-03-10T12:00:00.000Z");

      beforeEach(() => {
         // The ticker only has the environmentId; resolve it to a name.
         ctx.repository.getEnvironmentById.resolves({
            id: "proj-1",
            name: "my-environment",
            path: "/test",
            createdAt: new Date(),
            updatedAt: new Date(),
         });
         // fireDueSchedule re-reads the row by id before acting; default to the
         // standard due row. Tests that simulate a mid-flight edit override this.
         ctx.repository.getScheduleById.resolves(makeSchedule());
      });

      /** Pull the updateSchedule call that carried the nextRunAt advance. */
      function advanceUpdate() {
         return ctx.repository.updateSchedule
            .getCalls()
            .map((c) => c.args[1])
            .find((u) => "nextRunAt" in u);
      }

      it("fires the target package and advances nextRunAt on success", async () => {
         const schedule = makeSchedule({
            action: { type: "materialize", forceRefresh: true },
         });
         ctx.repository.getScheduleById.resolves(schedule);
         ctx.materializationService.createMaterialization.resolves(
            makeMaterialization({ id: "mat-9", status: "PENDING" }),
         );
         ctx.materializationService.startMaterialization.resolves(
            makeMaterialization({ id: "mat-9", status: "RUNNING" }),
         );

         await ctx.service.fireDueSchedule(schedule, now);

         // Dispatched against the resolved env name + target package, attributed
         // to the schedule (automatic) with its id.
         expect(
            ctx.materializationService.createMaterialization.calledWith(
               "my-environment",
               "pkg",
               {
                  forceRefresh: true,
                  autoLoadManifest: undefined,
                  triggeredBy: "schedule",
                  scheduleId: "sched-1",
               },
            ),
         ).toBe(true);
         // SUCCESS recorded.
         const recorded = ctx.repository.updateSchedule
            .getCalls()
            .map((c) => c.args[1])
            .find((u) => u.lastRunStatus !== undefined);
         expect(recorded?.lastRunStatus).toBe("SUCCESS");
         // nextRunAt advanced to a future instant.
         const advance = advanceUpdate();
         expect(advance?.nextRunAt).toBeInstanceOf(Date);
         expect((advance!.nextRunAt as Date).getTime()).toBeGreaterThan(
            now.getTime(),
         );
      });

      it("advances nextRunAt even when the fire is SKIPPED (conflict)", async () => {
         const schedule = makeSchedule();
         ctx.materializationService.createMaterialization.rejects(
            new MaterializationConflictError("already active"),
         );

         // Must not throw out of the ticker path.
         await ctx.service.fireDueSchedule(schedule, now);

         const skipped = ctx.repository.updateSchedule
            .getCalls()
            .map((c) => c.args[1])
            .find((u) => u.lastRunStatus !== undefined);
         expect(skipped?.lastRunStatus).toBe("SKIPPED");
         expect(advanceUpdate()?.nextRunAt).toBeInstanceOf(Date);
      });

      it("advances nextRunAt even when the fire FAILS", async () => {
         const schedule = makeSchedule();
         ctx.materializationService.createMaterialization.rejects(
            new Error("boom"),
         );

         await ctx.service.fireDueSchedule(schedule, now);

         const failed = ctx.repository.updateSchedule
            .getCalls()
            .map((c) => c.args[1])
            .find((u) => u.lastRunStatus !== undefined);
         expect(failed?.lastRunStatus).toBe("FAILED");
         expect(advanceUpdate()?.nextRunAt).toBeInstanceOf(Date);
      });

      it("does not backfill: advances past now, not by one interval", async () => {
         // Overdue by hours; cron fires every 5 min. The advance is the next
         // occurrence strictly after now — a single jump, not a replay.
         const schedule = makeSchedule({
            cron: "*/5 * * * *",
            timezone: "UTC",
            nextRunAt: new Date("2026-03-10T08:00:00.000Z"),
         });
         ctx.repository.getScheduleById.resolves(schedule);
         ctx.materializationService.createMaterialization.resolves(
            makeMaterialization({ status: "PENDING" }),
         );
         ctx.materializationService.startMaterialization.resolves(
            makeMaterialization({ status: "RUNNING" }),
         );

         await ctx.service.fireDueSchedule(schedule, now);

         // now = 12:00:00 → next */5 occurrence is 12:05:00, not 08:05:00.
         expect((advanceUpdate()!.nextRunAt as Date).toISOString()).toBe(
            "2026-03-10T12:05:00.000Z",
         );
      });

      it("fires only once per due schedule", async () => {
         const schedule = makeSchedule();
         ctx.materializationService.createMaterialization.resolves(
            makeMaterialization({ status: "PENDING" }),
         );
         ctx.materializationService.startMaterialization.resolves(
            makeMaterialization({ status: "RUNNING" }),
         );

         await ctx.service.fireDueSchedule(schedule, now);

         expect(
            ctx.materializationService.createMaterialization.callCount,
         ).toBe(1);
      });

      it("skips firing when the environment is gone but still advances", async () => {
         ctx.repository.getEnvironmentById.resolves(null);
         const schedule = makeSchedule();

         await ctx.service.fireDueSchedule(schedule, now);

         expect(ctx.materializationService.createMaterialization.called).toBe(
            false,
         );
         expect(advanceUpdate()?.nextRunAt).toBeInstanceOf(Date);
      });

      it("does nothing for a disabled schedule", async () => {
         const schedule = makeSchedule({ enabled: false });
         ctx.repository.getScheduleById.resolves(schedule);

         await ctx.service.fireDueSchedule(schedule, now);

         expect(ctx.materializationService.createMaterialization.called).toBe(
            false,
         );
         expect(ctx.repository.updateSchedule.called).toBe(false);
      });

      // ---- staleness: the row is re-read by id before firing ----

      it("skips a schedule deleted after it was selected", async () => {
         // Ticker selected it; the user deleted it before this tick fired.
         const stale = makeSchedule();
         ctx.repository.getScheduleById.resolves(null);

         await ctx.service.fireDueSchedule(stale, now);

         expect(ctx.materializationService.createMaterialization.called).toBe(
            false,
         );
         // Nothing to advance — the row is gone.
         expect(ctx.repository.updateSchedule.called).toBe(false);
      });

      it("skips a schedule disabled after it was selected", async () => {
         // The snapshot the ticker holds is still enabled; the current row isn't.
         const stale = makeSchedule({ enabled: true });
         ctx.repository.getScheduleById.resolves(
            makeSchedule({ enabled: false }),
         );

         await ctx.service.fireDueSchedule(stale, now);

         expect(ctx.materializationService.createMaterialization.called).toBe(
            false,
         );
         expect(ctx.repository.updateSchedule.called).toBe(false);
      });

      it("skips a schedule rescheduled into the future after selection", async () => {
         // e.g. the user edited the cron/timezone, which recomputed nextRunAt to
         // a future instant. The snapshot still looks due; the fresh row doesn't.
         const stale = makeSchedule();
         ctx.repository.getScheduleById.resolves(
            makeSchedule({
               nextRunAt: new Date("2026-03-10T18:00:00.000Z"), // after now
            }),
         );

         await ctx.service.fireDueSchedule(stale, now);

         expect(ctx.materializationService.createMaterialization.called).toBe(
            false,
         );
         expect(ctx.repository.updateSchedule.called).toBe(false);
      });

      it("dispatches against the fresh target package, not the stale snapshot", async () => {
         // Retargeted after selection: snapshot points at the old package, the
         // current row at the new one. The run must hit the new target.
         const stale = makeSchedule({ packageName: "old-pkg" });
         ctx.repository.getScheduleById.resolves(
            makeSchedule({ packageName: "new-pkg" }),
         );
         ctx.materializationService.createMaterialization.resolves(
            makeMaterialization({ status: "PENDING" }),
         );
         ctx.materializationService.startMaterialization.resolves(
            makeMaterialization({ status: "RUNNING" }),
         );

         await ctx.service.fireDueSchedule(stale, now);

         expect(
            ctx.materializationService.createMaterialization.calledWith(
               "my-environment",
               "new-pkg",
               sinon.match.any,
            ),
         ).toBe(true);
      });
   });
});
