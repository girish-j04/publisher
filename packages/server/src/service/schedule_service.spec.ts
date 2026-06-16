import { beforeEach, describe, expect, it } from "bun:test";
import * as sinon from "sinon";
import {
   BadRequestError,
   EnvironmentNotFoundError,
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
      getEnvironment: sandbox.stub().resolves({ getPackage }),
   } as unknown as EnvironmentStore;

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

      await expect(ctx.service.listSchedules("unknown", "pkg")).rejects.toThrow(
         EnvironmentNotFoundError,
      );
   });

   // ==================== QUERIES ====================

   describe("listSchedules", () => {
      it("lists schedules for the resolved environment + package", async () => {
         const schedules = [makeSchedule(), makeSchedule({ id: "sched-2" })];
         ctx.repository.listSchedules.resolves(schedules);

         const result = await ctx.service.listSchedules(
            "my-environment",
            "pkg",
            {
               limit: 10,
            },
         );

         expect(result).toEqual(schedules);
         expect(
            ctx.repository.listSchedules.calledWith("proj-1", "pkg", {
               limit: 10,
            }),
         ).toBe(true);
      });
   });

   describe("getSchedule", () => {
      it("returns a schedule scoped to the package", async () => {
         const schedule = makeSchedule();
         ctx.repository.getScheduleById.resolves(schedule);

         const result = await ctx.service.getSchedule(
            "my-environment",
            "pkg",
            "sched-1",
         );
         expect(result).toEqual(schedule);
      });

      it("throws ScheduleNotFoundError when missing", async () => {
         ctx.repository.getScheduleById.resolves(null);

         await expect(
            ctx.service.getSchedule("my-environment", "pkg", "missing"),
         ).rejects.toThrow(ScheduleNotFoundError);
      });

      it("throws ScheduleNotFoundError for a different package", async () => {
         ctx.repository.getScheduleById.resolves(
            makeSchedule({ packageName: "other-pkg" }),
         );

         await expect(
            ctx.service.getSchedule("my-environment", "pkg", "sched-1"),
         ).rejects.toThrow(ScheduleNotFoundError);
      });

      it("throws ScheduleNotFoundError for a different environment", async () => {
         ctx.repository.getScheduleById.resolves(
            makeSchedule({ environmentId: "other-env" }),
         );

         await expect(
            ctx.service.getSchedule("my-environment", "pkg", "sched-1"),
         ).rejects.toThrow(ScheduleNotFoundError);
      });
   });

   // ==================== CREATE ====================

   describe("createSchedule", () => {
      it("computes nextRunAt for an enabled schedule and defaults action/timezone", async () => {
         const result = await ctx.service.createSchedule(
            "my-environment",
            "pkg",
            { name: "nightly", cron: "0 0 * * *" },
         );

         const input = ctx.repository.createSchedule.firstCall.args[0];
         expect(input.environmentId).toBe("proj-1");
         expect(input.packageName).toBe("pkg");
         expect(input.timezone).toBe("UTC");
         expect(input.enabled).toBe(true);
         expect(input.action).toEqual({ type: "materialize" });
         expect(input.nextRunAt).toBeInstanceOf(Date);
         expect(result.id).toBe("sched-new");
         // package existence was verified
         expect(ctx.getPackage.calledWith("pkg", false)).toBe(true);
      });

      it("creates a disabled schedule with a null nextRunAt", async () => {
         await ctx.service.createSchedule("my-environment", "pkg", {
            name: "paused",
            cron: "0 0 * * *",
            enabled: false,
         });

         const input = ctx.repository.createSchedule.firstCall.args[0];
         expect(input.enabled).toBe(false);
         expect(input.nextRunAt).toBeNull();
      });

      it("passes action flags through", async () => {
         await ctx.service.createSchedule("my-environment", "pkg", {
            name: "refresh",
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
            ctx.service.createSchedule("my-environment", "pkg", {
               name: "   ",
               cron: "0 0 * * *",
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("rejects an invalid cron", async () => {
         await expect(
            ctx.service.createSchedule("my-environment", "pkg", {
               name: "bad",
               cron: "99 99 * * *",
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("rejects an invalid timezone", async () => {
         await expect(
            ctx.service.createSchedule("my-environment", "pkg", {
               name: "bad",
               cron: "0 0 * * *",
               timezone: "Not/AZone",
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("rejects an unsupported action type", async () => {
         await expect(
            ctx.service.createSchedule("my-environment", "pkg", {
               name: "bad",
               cron: "0 0 * * *",
               action: { type: "report" } as never,
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("translates a duplicate-name collision into ScheduleConflictError", async () => {
         ctx.repository.createSchedule.rejects(
            new DuplicateScheduleNameError("proj-1", "pkg", "nightly"),
         );

         await expect(
            ctx.service.createSchedule("my-environment", "pkg", {
               name: "nightly",
               cron: "0 0 * * *",
            }),
         ).rejects.toThrow(ScheduleConflictError);
      });
   });

   // ==================== UPDATE ====================

   describe("updateSchedule", () => {
      beforeEach(() => {
         ctx.repository.getScheduleById.resolves(makeSchedule());
      });

      it("recomputes nextRunAt when the cron changes", async () => {
         await ctx.service.updateSchedule("my-environment", "pkg", "sched-1", {
            cron: "*/15 * * * *",
         });

         const [, updates] = ctx.repository.updateSchedule.firstCall.args;
         expect(updates.cron).toBe("*/15 * * * *");
         expect(updates.nextRunAt).toBeInstanceOf(Date);
      });

      it("recomputes nextRunAt when the timezone changes", async () => {
         await ctx.service.updateSchedule("my-environment", "pkg", "sched-1", {
            timezone: "UTC",
         });

         const [, updates] = ctx.repository.updateSchedule.firstCall.args;
         expect(updates.nextRunAt).toBeInstanceOf(Date);
      });

      it("nulls nextRunAt when the schedule is disabled", async () => {
         await ctx.service.updateSchedule("my-environment", "pkg", "sched-1", {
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

         await ctx.service.updateSchedule("my-environment", "pkg", "sched-1", {
            enabled: true,
         });

         const [, updates] = ctx.repository.updateSchedule.firstCall.args;
         expect(updates.enabled).toBe(true);
         expect(updates.nextRunAt).toBeInstanceOf(Date);
      });

      it("leaves nextRunAt untouched for a name-only edit", async () => {
         await ctx.service.updateSchedule("my-environment", "pkg", "sched-1", {
            name: "renamed",
         });

         const [, updates] = ctx.repository.updateSchedule.firstCall.args;
         expect(updates.name).toBe("renamed");
         expect("nextRunAt" in updates).toBe(false);
      });

      it("rejects an empty name", async () => {
         await expect(
            ctx.service.updateSchedule("my-environment", "pkg", "sched-1", {
               name: "  ",
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("rejects an invalid cron", async () => {
         await expect(
            ctx.service.updateSchedule("my-environment", "pkg", "sched-1", {
               cron: "not a cron",
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("throws ScheduleNotFoundError when the schedule is missing", async () => {
         ctx.repository.getScheduleById.resolves(null);

         await expect(
            ctx.service.updateSchedule("my-environment", "pkg", "missing", {
               name: "x",
            }),
         ).rejects.toThrow(ScheduleNotFoundError);
      });

      it("translates a duplicate-name collision into ScheduleConflictError", async () => {
         ctx.repository.updateSchedule.rejects(
            new DuplicateScheduleNameError("proj-1", "pkg", "taken"),
         );

         await expect(
            ctx.service.updateSchedule("my-environment", "pkg", "sched-1", {
               name: "taken",
            }),
         ).rejects.toThrow(ScheduleConflictError);
      });
   });

   // ==================== DELETE ====================

   describe("deleteSchedule", () => {
      it("deletes an existing schedule", async () => {
         ctx.repository.getScheduleById.resolves(makeSchedule());
         ctx.repository.deleteSchedule.resolves();

         await ctx.service.deleteSchedule("my-environment", "pkg", "sched-1");

         expect(ctx.repository.deleteSchedule.calledWith("sched-1")).toBe(true);
      });

      it("throws ScheduleNotFoundError when missing", async () => {
         ctx.repository.getScheduleById.resolves(null);

         await expect(
            ctx.service.deleteSchedule("my-environment", "pkg", "missing"),
         ).rejects.toThrow(ScheduleNotFoundError);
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
            "pkg",
            "sched-1",
         );

         expect(result.id).toBe("mat-9");
         // action flags forwarded
         expect(
            ctx.materializationService.createMaterialization.calledWith(
               "my-environment",
               "pkg",
               { forceRefresh: true, autoLoadManifest: undefined },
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
            ctx.service.runScheduleNow("my-environment", "pkg", "sched-1"),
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
            ctx.service.runScheduleNow("my-environment", "pkg", "sched-1"),
         ).rejects.toThrow("boom");

         const [, updates] = ctx.repository.updateSchedule.firstCall.args;
         expect(updates.lastRunStatus).toBe("FAILED");
      });
   });
});
