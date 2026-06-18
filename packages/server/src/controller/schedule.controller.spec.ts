import { beforeEach, describe, expect, it } from "bun:test";
import * as sinon from "sinon";
import { BadRequestError } from "../errors";
import { ScheduleService } from "../service/schedule_service";
import { ScheduleController } from "./schedule.controller";

function createCtx() {
   const scheduleService = {
      listSchedules: sinon.stub().resolves([]),
      getSchedule: sinon.stub().resolves({}),
      createSchedule: sinon.stub().resolves({}),
      updateSchedule: sinon.stub().resolves({}),
      deleteSchedule: sinon.stub().resolves(),
      runScheduleNow: sinon.stub().resolves({}),
   } as unknown as sinon.SinonStubbedInstance<ScheduleService>;

   const controller = new ScheduleController(
      scheduleService as unknown as ScheduleService,
   );
   return { scheduleService, controller };
}

describe("ScheduleController", () => {
   let ctx: ReturnType<typeof createCtx>;

   beforeEach(() => {
      ctx = createCtx();
   });

   describe("createSchedule", () => {
      it("forwards a well-formed body to the service", async () => {
         await ctx.controller.createSchedule("env", {
            name: "nightly",
            packageName: "pkg",
            cron: "0 2 * * *",
            timezone: "UTC",
            enabled: false,
            action: { type: "materialize", forceRefresh: true },
         });

         expect(
            ctx.scheduleService.createSchedule.calledWith("env", {
               name: "nightly",
               packageName: "pkg",
               cron: "0 2 * * *",
               timezone: "UTC",
               enabled: false,
               action: { type: "materialize", forceRefresh: true },
            }),
         ).toBe(true);
      });

      it("omits optional fields that were not supplied", async () => {
         await ctx.controller.createSchedule("env", {
            name: "nightly",
            packageName: "pkg",
            cron: "0 2 * * *",
         });

         const params = ctx.scheduleService.createSchedule.firstCall.args[1];
         expect(params).toEqual({
            name: "nightly",
            packageName: "pkg",
            cron: "0 2 * * *",
         });
      });

      it("rejects a missing name", async () => {
         await expect(
            ctx.controller.createSchedule("env", {
               packageName: "pkg",
               cron: "0 2 * * *",
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("rejects a missing packageName", async () => {
         await expect(
            ctx.controller.createSchedule("env", {
               name: "x",
               cron: "0 2 * * *",
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("rejects a missing cron", async () => {
         await expect(
            ctx.controller.createSchedule("env", {
               name: "x",
               packageName: "pkg",
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("rejects a non-string timezone", async () => {
         await expect(
            ctx.controller.createSchedule("env", {
               name: "x",
               packageName: "pkg",
               cron: "0 2 * * *",
               timezone: 5,
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("rejects a non-boolean enabled", async () => {
         await expect(
            ctx.controller.createSchedule("env", {
               name: "x",
               packageName: "pkg",
               cron: "0 2 * * *",
               enabled: "yes",
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("rejects a non-object action", async () => {
         await expect(
            ctx.controller.createSchedule("env", {
               name: "x",
               packageName: "pkg",
               cron: "0 2 * * *",
               action: "materialize",
            }),
         ).rejects.toThrow(BadRequestError);
      });

      it("rejects an array action", async () => {
         await expect(
            ctx.controller.createSchedule("env", {
               name: "x",
               packageName: "pkg",
               cron: "0 2 * * *",
               action: [],
            }),
         ).rejects.toThrow(BadRequestError);
      });
   });

   describe("updateSchedule", () => {
      it("forwards only the provided fields", async () => {
         await ctx.controller.updateSchedule("env", "sched-1", {
            enabled: false,
         });

         const params = ctx.scheduleService.updateSchedule.firstCall.args[2];
         expect(params).toEqual({ enabled: false });
      });

      it("forwards a packageName retarget", async () => {
         await ctx.controller.updateSchedule("env", "sched-1", {
            packageName: "other-pkg",
         });

         const params = ctx.scheduleService.updateSchedule.firstCall.args[2];
         expect(params).toEqual({ packageName: "other-pkg" });
      });

      it("accepts an empty body (no-op edit)", async () => {
         await ctx.controller.updateSchedule("env", "sched-1", {});
         expect(ctx.scheduleService.updateSchedule.firstCall.args[2]).toEqual(
            {},
         );
      });

      it("rejects a non-string cron", async () => {
         await expect(
            ctx.controller.updateSchedule("env", "sched-1", { cron: 3 }),
         ).rejects.toThrow(BadRequestError);
      });
   });

   describe("delegation", () => {
      it("listSchedules passes pagination options through", async () => {
         await ctx.controller.listSchedules("env", { limit: 5 });
         expect(
            ctx.scheduleService.listSchedules.calledWith("env", { limit: 5 }),
         ).toBe(true);
      });

      it("getSchedule delegates", async () => {
         await ctx.controller.getSchedule("env", "sched-1");
         expect(
            ctx.scheduleService.getSchedule.calledWith("env", "sched-1"),
         ).toBe(true);
      });

      it("deleteSchedule delegates", async () => {
         await ctx.controller.deleteSchedule("env", "sched-1");
         expect(
            ctx.scheduleService.deleteSchedule.calledWith("env", "sched-1"),
         ).toBe(true);
      });

      it("runScheduleNow delegates", async () => {
         await ctx.controller.runScheduleNow("env", "sched-1");
         expect(
            ctx.scheduleService.runScheduleNow.calledWith("env", "sched-1"),
         ).toBe(true);
      });
   });
});
