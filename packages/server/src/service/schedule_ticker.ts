import { logger } from "../logger";
import { ScheduleService } from "./schedule_service";

export interface ScheduleTickerOptions {
   /** Poll cadence in milliseconds. */
   intervalMs: number;
   /**
    * Max schedules dispatched per tick. Bounds a worst-case boot reconcile
    * (many schedules overdue after long downtime) so one tick can't fan out
    * an unbounded burst. Undefined = no cap.
    */
   batchLimit?: number;
}

/**
 * In-process scheduler ticker (F5).
 *
 * Polls {@link ScheduleService.listDueSchedules} every `intervalMs` and fires
 * each due schedule via {@link ScheduleService.fireDueSchedule}, which records
 * the dispatch outcome and advances `nextRunAt` (run-once, no backfill — see
 * that method). This is the whole "make schedules actually run" mechanism;
 * before F5 schedules computed a `nextRunAt` that nothing consumed.
 *
 * **Single-worker design** (team-ratified): the schedules table lives in this
 * worker's local DuckDB and there is no distributed lease, so exactly one
 * Publisher process should run a ticker. Multiple replicas would double-fire;
 * the kill switch ({@link ScheduleTickerOptions} via `PUBLISHER_SCHEDULER_ENABLED`)
 * is how you'd keep extra replicas passive.
 *
 * Robustness contract:
 *  - **Per-schedule isolation** — `fireDueSchedule` is non-throwing, but the
 *    per-schedule loop is also wrapped so an unexpected throw can't abandon
 *    the rest of the batch.
 *  - **No overlap** — a reentrancy guard skips a tick if the previous one is
 *    still running (a slow batch must not stack up behind the interval).
 *  - **Resilient loop** — a failure inside a tick is logged, never thrown out
 *    of the timer callback, so the interval keeps ticking.
 *  - **Non-blocking** — the interval is `unref`'d so it never holds the
 *    process open at shutdown.
 */
export class ScheduleTicker {
   private timer: ReturnType<typeof setInterval> | null = null;
   private ticking = false;

   constructor(
      private service: ScheduleService,
      private options: ScheduleTickerOptions,
   ) {}

   /**
    * Begin polling. Idempotent (a second call while running is a no-op). Runs
    * one tick immediately — this is the boot reconcile: schedules that came
    * due while the process was down are picked up at startup rather than after
    * a full interval, under the same run-once/no-backfill semantics.
    */
   start(): void {
      if (this.timer) {
         return;
      }
      logger.info("Scheduler ticker starting", {
         intervalMs: this.options.intervalMs,
      });
      // Boot reconcile: don't wait a full interval to catch overdue schedules.
      void this.tick();
      this.timer = setInterval(() => {
         void this.tick();
      }, this.options.intervalMs);
      // Never keep the event loop alive solely for the ticker.
      this.timer.unref?.();
   }

   /** Stop polling. Safe to call when not running. */
   stop(): void {
      if (this.timer) {
         clearInterval(this.timer);
         this.timer = null;
         logger.info("Scheduler ticker stopped");
      }
   }

   /** True while a tick is in flight (exposed for tests/diagnostics). */
   get isRunning(): boolean {
      return this.timer !== null;
   }

   /**
    * Run a single poll cycle: select due schedules and fire each sequentially.
    * Sequential (not parallel) keeps the single-worker firing predictable and
    * lets the per-package active-materialization guard do its job. Public so a
    * test (or an ops endpoint) can drive one cycle deterministically.
    */
   async tick(now: Date = new Date()): Promise<void> {
      if (this.ticking) {
         // Previous tick still running; let it finish rather than overlap.
         return;
      }
      this.ticking = true;
      try {
         const due = await this.service.listDueSchedules(
            now,
            this.options.batchLimit,
         );
         if (due.length === 0) {
            return;
         }
         let fired = 0;
         for (const schedule of due) {
            try {
               await this.service.fireDueSchedule(schedule, now);
               fired++;
            } catch (err) {
               // fireDueSchedule is non-throwing by contract; this is a
               // belt-and-suspenders guard so one schedule can't abort the
               // batch.
               logger.error("Scheduler: unexpected error firing schedule", {
                  scheduleId: schedule.id,
                  error: err instanceof Error ? err.message : String(err),
               });
            }
         }
         logger.info("Scheduler tick complete", { due: due.length, fired });
      } catch (err) {
         // A failure selecting due schedules (e.g. transient DB error) must
         // not kill the interval — log and try again next tick.
         logger.error("Scheduler tick failed", {
            error: err instanceof Error ? err.message : String(err),
         });
      } finally {
         this.ticking = false;
      }
   }
}
