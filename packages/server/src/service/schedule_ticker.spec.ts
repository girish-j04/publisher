import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as sinon from "sinon";
import { Schedule } from "../storage/DatabaseInterface";
import { ScheduleService } from "./schedule_service";
import { ScheduleTicker } from "./schedule_ticker";

function makeSchedule(overrides: Partial<Schedule> = {}): Schedule {
   return {
      id: "sched-1",
      environmentId: "proj-1",
      packageName: "pkg",
      name: "nightly",
      cron: "*/5 * * * *",
      timezone: "UTC",
      enabled: true,
      action: { type: "materialize" },
      nextRunAt: new Date("2026-03-10T11:00:00.000Z"),
      lastRunAt: null,
      lastRunStatus: null,
      lastMaterializationId: null,
      createdAt: new Date("2026-01-01"),
      updatedAt: new Date("2026-01-01"),
      ...overrides,
   };
}

describe("ScheduleTicker", () => {
   let sandbox: sinon.SinonSandbox;
   let service: sinon.SinonStubbedInstance<ScheduleService>;
   let ticker: ScheduleTicker;

   beforeEach(() => {
      sandbox = sinon.createSandbox();
      service = {
         listDueSchedules: sandbox.stub().resolves([]),
         fireDueSchedule: sandbox.stub().resolves(),
      } as unknown as sinon.SinonStubbedInstance<ScheduleService>;
      ticker = new ScheduleTicker(service as unknown as ScheduleService, {
         intervalMs: 1000,
      });
   });

   afterEach(() => {
      ticker.stop();
      sandbox.restore();
   });

   describe("tick", () => {
      it("fires every due schedule via the service", async () => {
         const due = [makeSchedule(), makeSchedule({ id: "sched-2" })];
         service.listDueSchedules.resolves(due);

         await ticker.tick(new Date("2026-03-10T12:00:00.000Z"));

         expect(service.fireDueSchedule.callCount).toBe(2);
         expect(service.fireDueSchedule.firstCall.args[0]).toBe(due[0]);
      });

      it("threads the tick clock through to each fire", async () => {
         const now = new Date("2026-03-10T12:00:00.000Z");
         service.listDueSchedules.resolves([makeSchedule()]);

         await ticker.tick(now);

         expect(service.listDueSchedules.calledWith(now)).toBe(true);
         expect(service.fireDueSchedule.firstCall.args[1]).toBe(now);
      });

      it("does nothing when no schedules are due", async () => {
         service.listDueSchedules.resolves([]);

         await ticker.tick();

         expect(service.fireDueSchedule.called).toBe(false);
      });

      it("isolates a throwing schedule so the rest still fire", async () => {
         const due = [
            makeSchedule({ id: "a" }),
            makeSchedule({ id: "b" }),
            makeSchedule({ id: "c" }),
         ];
         service.listDueSchedules.resolves(due);
         service.fireDueSchedule
            .withArgs(due[1], sinon.match.any)
            .rejects(new Error("boom"));

         // The whole tick resolves despite the middle one throwing.
         await ticker.tick();

         expect(service.fireDueSchedule.callCount).toBe(3);
      });

      it("survives a failure selecting due schedules", async () => {
         service.listDueSchedules.rejects(new Error("db down"));

         // Does not throw out of the tick.
         await ticker.tick();

         expect(service.fireDueSchedule.called).toBe(false);
      });

      it("skips overlapping ticks (reentrancy guard)", async () => {
         let release: () => void = () => {};
         const gate = new Promise<void>((r) => {
            release = r;
         });
         service.listDueSchedules.callsFake(async () => {
            await gate;
            return [];
         });

         const first = ticker.tick();
         // Second tick while the first is still awaiting the gate: no-op.
         const second = ticker.tick();
         await second;
         expect(service.listDueSchedules.callCount).toBe(1);

         release();
         await first;
      });
   });

   describe("start / stop", () => {
      it("runs an immediate boot-reconcile tick on start", async () => {
         const clock = sandbox.useFakeTimers();
         service.listDueSchedules.resolves([]);

         ticker.start();
         // The immediate tick is dispatched synchronously (no interval wait).
         await clock.tickAsync(0);

         expect(service.listDueSchedules.called).toBe(true);
         expect(ticker.isRunning).toBe(true);
         clock.restore();
      });

      it("keeps ticking on the interval", async () => {
         const clock = sandbox.useFakeTimers();
         service.listDueSchedules.resolves([]);

         ticker.start();
         await clock.tickAsync(0); // boot tick
         await clock.tickAsync(1000); // first interval
         await clock.tickAsync(1000); // second interval

         expect(service.listDueSchedules.callCount).toBe(3);
         clock.restore();
      });

      it("is idempotent — a second start does not double-schedule", async () => {
         const clock = sandbox.useFakeTimers();
         service.listDueSchedules.resolves([]);

         ticker.start();
         ticker.start();
         await clock.tickAsync(0);
         await clock.tickAsync(1000);

         // One boot tick + one interval tick, not doubled.
         expect(service.listDueSchedules.callCount).toBe(2);
         clock.restore();
      });

      it("stops ticking after stop()", async () => {
         const clock = sandbox.useFakeTimers();
         service.listDueSchedules.resolves([]);

         ticker.start();
         await clock.tickAsync(0);
         ticker.stop();
         expect(ticker.isRunning).toBe(false);

         await clock.tickAsync(5000);
         // Only the boot tick ran; the interval was cleared.
         expect(service.listDueSchedules.callCount).toBe(1);
         clock.restore();
      });
   });
});
