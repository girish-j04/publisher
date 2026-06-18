import {
   BadRequestError,
   FrozenConfigError,
   MaterializationConflictError,
   ScheduleConflictError,
   ScheduleNotFoundError,
} from "../errors";
import { logger } from "../logger";
import {
   Materialization,
   ResourceRepository,
   Schedule,
   ScheduleAction,
   ScheduleRunStatus,
   UpdateScheduleInput,
} from "../storage/DatabaseInterface";
import { DuplicateScheduleNameError } from "../storage/duckdb/ScheduleRepository";
import { EnvironmentStore } from "./environment_store";
import {
   MaterializationService,
   MaterializationTrigger,
} from "./materialization_service";
import { resolveEnvironmentId } from "./resolve_environment";
import { computeNextRun, isValidCron, isValidTimezone } from "./schedule_cron";

/**
 * User-supplied fields for creating a schedule. `nextRunAt` and the `lastRun*`
 * bookkeeping are derived/maintained by the service, never set by a caller.
 */
export interface CreateScheduleParams {
   name: string;
   /** The package this schedule materializes (the action target). */
   packageName: string;
   cron: string;
   /** IANA zone the cron is interpreted in. Defaults to "UTC" when omitted. */
   timezone?: string;
   /** Defaults to true. A disabled schedule is created with a null nextRunAt. */
   enabled?: boolean;
   /** Defaults to `{ type: "materialize" }`. */
   action?: ScheduleAction;
}

/**
 * Partial edit to a schedule. Every field is optional; only provided fields
 * change. `nextRunAt` is recomputed as a side effect of cron/timezone/enabled
 * edits (see {@link ScheduleService.updateSchedule}) — it is not directly
 * settable here.
 */
export interface UpdateScheduleParams {
   name?: string;
   packageName?: string;
   cron?: string;
   timezone?: string;
   enabled?: boolean;
   action?: ScheduleAction;
}

/**
 * Validate and normalize a schedule action. Today the only supported action is
 * a package materialization; the optional flags mirror
 * `MaterializationService.createMaterialization` options. Unknown action types
 * and non-boolean flags are rejected as 400s rather than silently coerced.
 */
function normalizeAction(action?: ScheduleAction): ScheduleAction {
   if (!action) {
      return { type: "materialize" };
   }
   if (action.type !== "materialize") {
      throw new BadRequestError(
         `Unsupported schedule action type: ${String(action.type)}`,
      );
   }
   const normalized: ScheduleAction = { type: "materialize" };
   if (action.forceRefresh !== undefined) {
      if (typeof action.forceRefresh !== "boolean") {
         throw new BadRequestError("action.forceRefresh must be a boolean");
      }
      normalized.forceRefresh = action.forceRefresh;
   }
   if (action.autoLoadManifest !== undefined) {
      if (typeof action.autoLoadManifest !== "boolean") {
         throw new BadRequestError("action.autoLoadManifest must be a boolean");
      }
      normalized.autoLoadManifest = action.autoLoadManifest;
   }
   return normalized;
}

/**
 * Business logic for schedules: CRUD with validation, authoritative
 * `nextRunAt` maintenance, and manual "run now" dispatch.
 *
 * A schedule is an **environment-scoped** recurring trigger (a sibling of
 * connections and packages) that fires a {@link ScheduleAction} on a cron
 * cadence; `packageName` is the materialize *target*, and schedules are unique
 * by `(environment, name)`. This service owns the single source of truth for
 * *when* a schedule next fires — `nextRunAt` is always derived here from the
 * cron + timezone via {@link computeNextRun}, so the F5 ticker only ever has to
 * read it, never recompute on the read path.
 *
 * All validation lives at this layer (not the controller) so every entry
 * point — REST today, the ticker's run dispatch, and any future declarative
 * config loader — goes through the same gates. Mutations are refused with a 403
 * when `publisher.config.json` has `frozenConfig: true`; run-now (and the
 * ticker) are operational triggers, not config edits, so they stay ungated.
 */
export class ScheduleService {
   constructor(
      private environmentStore: EnvironmentStore,
      private materializationService: MaterializationService,
   ) {}

   private get repository(): ResourceRepository {
      return this.environmentStore.storageManager.getRepository();
   }

   /** Refuse config-editing operations when the publisher config is frozen. */
   private assertNotFrozen(): void {
      if (this.environmentStore.publisherConfigIsFrozen) {
         throw new FrozenConfigError();
      }
   }

   // ==================== QUERIES ====================

   async listSchedules(
      environmentName: string,
      options?: { limit?: number; offset?: number },
   ): Promise<Schedule[]> {
      const environmentId = await this.resolveEnvironmentId(environmentName);
      return this.repository.listSchedules(environmentId, options);
   }

   /**
    * Fetch a single schedule, enforcing that it belongs to the requested
    * environment. A schedule in another environment reads as "not found"
    * rather than leaking its existence.
    */
   async getSchedule(
      environmentName: string,
      scheduleId: string,
   ): Promise<Schedule> {
      const environmentId = await this.resolveEnvironmentId(environmentName);
      const schedule = await this.repository.getScheduleById(scheduleId);
      if (!schedule || schedule.environmentId !== environmentId) {
         throw new ScheduleNotFoundError(`Schedule ${scheduleId} not found`);
      }
      return schedule;
   }

   /**
    * Schedules eligible to fire at `now` (enabled, non-null `nextRunAt <= now`),
    * soonest-first. This is the query the F5 ticker polls each tick; it spans
    * every environment, so the ticker resolves each schedule's environment name
    * from its `environmentId` when dispatching.
    */
   listDueSchedules(now: Date, limit?: number): Promise<Schedule[]> {
      return this.repository.listDueSchedules(now, limit);
   }

   // ==================== MUTATIONS ====================

   async createSchedule(
      environmentName: string,
      params: CreateScheduleParams,
   ): Promise<Schedule> {
      this.assertNotFrozen();
      const environmentId = await this.resolveEnvironmentId(environmentName);

      const name = (params.name ?? "").trim();
      if (!name) {
         throw new BadRequestError("Schedule name is required");
      }
      const packageName = (params.packageName ?? "").trim();
      if (!packageName) {
         throw new BadRequestError("Schedule packageName is required");
      }
      // Verify the target package exists (throws PackageNotFoundError -> 404).
      await this.assertPackageExists(environmentName, packageName);

      if (!isValidCron(params.cron)) {
         throw new BadRequestError(
            `Invalid cron expression: ${String(params.cron)}`,
         );
      }
      const timezone = params.timezone ?? "UTC";
      if (!isValidTimezone(timezone)) {
         throw new BadRequestError(`Invalid timezone: ${timezone}`);
      }
      const action = normalizeAction(params.action);
      const enabled = params.enabled ?? true;

      // Only an enabled schedule gets a next run; a disabled one is dormant
      // until re-enabled (which recomputes nextRunAt).
      const nextRunAt = enabled
         ? computeNextRun(params.cron, timezone, new Date())
         : null;

      try {
         return await this.repository.createSchedule({
            environmentId,
            packageName,
            name,
            cron: params.cron,
            timezone,
            enabled,
            action,
            nextRunAt,
         });
      } catch (err) {
         throw this.translateDuplicate(err, name, environmentName);
      }
   }

   async updateSchedule(
      environmentName: string,
      scheduleId: string,
      params: UpdateScheduleParams,
   ): Promise<Schedule> {
      this.assertNotFrozen();
      const existing = await this.getSchedule(environmentName, scheduleId);

      const updates: UpdateScheduleInput = {};

      if (params.name !== undefined) {
         const name = params.name.trim();
         if (!name) {
            throw new BadRequestError("Schedule name cannot be empty");
         }
         updates.name = name;
      }
      if (params.packageName !== undefined) {
         const packageName = params.packageName.trim();
         if (!packageName) {
            throw new BadRequestError("Schedule packageName cannot be empty");
         }
         await this.assertPackageExists(environmentName, packageName);
         updates.packageName = packageName;
      }
      if (params.cron !== undefined) {
         if (!isValidCron(params.cron)) {
            throw new BadRequestError(
               `Invalid cron expression: ${params.cron}`,
            );
         }
         updates.cron = params.cron;
      }
      if (params.timezone !== undefined) {
         if (!isValidTimezone(params.timezone)) {
            throw new BadRequestError(`Invalid timezone: ${params.timezone}`);
         }
         updates.timezone = params.timezone;
      }
      if (params.action !== undefined) {
         updates.action = normalizeAction(params.action);
      }
      if (params.enabled !== undefined) {
         updates.enabled = params.enabled;
      }

      // Recompute the authoritative nextRunAt as a side effect of cadence or
      // enablement edits. A plain rename/retarget/action edit leaves the
      // existing schedule untouched so we don't shift the next firing.
      const effectiveEnabled = params.enabled ?? existing.enabled;
      const effectiveCron = updates.cron ?? existing.cron;
      const effectiveTimezone = updates.timezone ?? existing.timezone;
      const cadenceChanged =
         updates.cron !== undefined || updates.timezone !== undefined;
      const turnedOn = params.enabled === true && !existing.enabled;

      if (!effectiveEnabled) {
         updates.nextRunAt = null;
      } else if (cadenceChanged || turnedOn) {
         updates.nextRunAt = computeNextRun(
            effectiveCron,
            effectiveTimezone,
            new Date(),
         );
      }

      try {
         return await this.repository.updateSchedule(existing.id, updates);
      } catch (err) {
         throw this.translateDuplicate(
            err,
            updates.name ?? existing.name,
            environmentName,
         );
      }
   }

   async deleteSchedule(
      environmentName: string,
      scheduleId: string,
   ): Promise<void> {
      this.assertNotFrozen();
      const schedule = await this.getSchedule(environmentName, scheduleId);
      await this.repository.deleteSchedule(schedule.id);
   }

   // ==================== RUN NOW ====================

   /**
    * Manually fire a schedule's action immediately, regardless of its cron or
    * enabled state. Records the dispatch outcome on the schedule but leaves
    * `nextRunAt` alone — a manual run is out-of-band and must not shift the
    * recurring cadence. Surfaces a 409 if the target package already has an
    * active materialization. Not gated by frozenConfig: running is an
    * operation, not a config edit.
    */
   async runScheduleNow(
      environmentName: string,
      scheduleId: string,
   ): Promise<Materialization> {
      const schedule = await this.getSchedule(environmentName, scheduleId);
      // A manual run-now is attributed as "manual" but still carries the
      // scheduleId, so it shows up in the schedule's run history.
      return this.triggerMaterialization(environmentName, schedule, "manual");
   }

   /**
    * Fire a due schedule from the ticker, then advance its `nextRunAt`.
    *
    * Unlike {@link runScheduleNow}, this is the *automatic* path:
    *  - It resolves the environment name from the schedule's `environmentId`
    *    (the ticker polls across all environments, so it only has the id).
    *  - It is **non-throwing** — the dispatch outcome is already recorded on
    *    the schedule by {@link triggerMaterialization} (SUCCESS / SKIPPED /
    *    FAILED), so a conflict or failure here is expected operation, not a
    *    ticker error. We swallow so one bad schedule never stalls the tick.
    *  - It **always advances** `nextRunAt` to the next occurrence strictly
    *    after `now`, regardless of outcome. This is the run-once / no-backfill
    *    contract: an overdue schedule fires once and jumps to the next *future*
    *    occurrence rather than replaying every missed interval, and a
    *    perpetually-conflicting or failing schedule never tight-loops the
    *    ticker by staying due every tick.
    *
    * `now` is the tick's clock, threaded through so a tick is deterministic and
    * the advance is measured from the same instant the due-query used.
    */
   async fireDueSchedule(
      schedule: Schedule,
      now: Date = new Date(),
   ): Promise<void> {
      // Re-read the row by id before acting. The ticker selected `schedule` from
      // an earlier snapshot (listDueSchedules), and in the gap before it fires a
      // user may have disabled, retargeted, rescheduled, or deleted it. Acting on
      // the stale snapshot could dispatch a run the user just cancelled, or send
      // it to the old target package — so we re-validate against the current row
      // and use *that* row (not the snapshot) for both the trigger and advance.
      const fresh = await this.repository.getScheduleById(schedule.id);
      if (!fresh) {
         // Deleted between selection and fire — nothing to fire or advance.
         return;
      }
      if (!fresh.enabled) {
         // Disabled in the gap. listDueSchedules never re-selects a disabled
         // row, so leave nextRunAt as-is; it fires once if/when re-enabled
         // (run-once semantics).
         return;
      }
      if (!fresh.nextRunAt || fresh.nextRunAt.getTime() > now.getTime()) {
         // Rescheduled forward in the gap (e.g. cron/timezone edited, which
         // recomputes nextRunAt) or no longer scheduled. Its next occurrence is
         // already in the future, so don't fire now.
         return;
      }

      const environment = await this.repository.getEnvironmentById(
         fresh.environmentId,
      );
      if (!environment) {
         // The environment was deleted out from under the schedule (its
         // cascade should have removed this row). Advance anyway so we don't
         // re-select it every tick, and log so the orphan is visible.
         logger.warn("Scheduler: skipping schedule with missing environment", {
            scheduleId: fresh.id,
            environmentId: fresh.environmentId,
         });
         await this.advanceNextRun(fresh, now);
         return;
      }

      try {
         await this.triggerMaterialization(environment.name, fresh, "schedule");
      } catch {
         // Outcome already recorded on the schedule by triggerMaterialization;
         // the ticker treats SKIPPED/FAILED as normal and keeps going.
      } finally {
         await this.advanceNextRun(fresh, now);
      }
   }

   /**
    * Recompute `nextRunAt` to the next occurrence strictly after `now` and
    * persist it. Used by the ticker after a fire. Never throws on a bad
    * stored cron (the service validates on write, so this is defensive): it
    * logs and leaves `nextRunAt` as-is, which the ticker tolerates.
    */
   private async advanceNextRun(schedule: Schedule, now: Date): Promise<void> {
      try {
         const nextRunAt = computeNextRun(
            schedule.cron,
            schedule.timezone,
            now,
         );
         await this.repository.updateSchedule(schedule.id, { nextRunAt });
      } catch (err) {
         logger.error("Scheduler: failed to advance nextRunAt", {
            scheduleId: schedule.id,
            cron: schedule.cron,
            error: err instanceof Error ? err.message : String(err),
         });
      }
   }

   /**
    * Create + start a materialization for the schedule's target package and
    * record the dispatch outcome (SUCCESS / SKIPPED / FAILED) on the schedule.
    * The status reflects the *dispatch*, not the eventual build result —
    * materializations run in the background, so we can only know whether the
    * run was kicked off, skipped due to an active build, or failed to start.
    *
    * Rethrows so callers can react: the REST run-now path maps the error to an
    * HTTP status; the F5 ticker will wrap this in a non-throwing catch.
    */
   private async triggerMaterialization(
      environmentName: string,
      schedule: Schedule,
      triggeredBy: MaterializationTrigger,
   ): Promise<Materialization> {
      const ranAt = new Date();
      try {
         const created =
            await this.materializationService.createMaterialization(
               environmentName,
               schedule.packageName,
               {
                  forceRefresh: schedule.action.forceRefresh,
                  autoLoadManifest: schedule.action.autoLoadManifest,
                  // Attribution (F6): record who triggered the run and which
                  // schedule it came from, for run-history filtering.
                  triggeredBy,
                  scheduleId: schedule.id,
               },
            );
         const started = await this.materializationService.startMaterialization(
            environmentName,
            schedule.packageName,
            created.id,
         );
         await this.recordRun(schedule.id, ranAt, "SUCCESS", created.id);
         return started;
      } catch (err) {
         const status: ScheduleRunStatus =
            err instanceof MaterializationConflictError ? "SKIPPED" : "FAILED";
         await this.recordRun(schedule.id, ranAt, status);
         if (status === "FAILED") {
            logger.error("Schedule run failed to dispatch", {
               scheduleId: schedule.id,
               packageName: schedule.packageName,
               error: err instanceof Error ? err.message : String(err),
            });
         }
         throw err;
      }
   }

   private async recordRun(
      scheduleId: string,
      ranAt: Date,
      status: ScheduleRunStatus,
      materializationId?: string,
   ): Promise<void> {
      const updates: UpdateScheduleInput = {
         lastRunAt: ranAt,
         lastRunStatus: status,
      };
      if (materializationId !== undefined) {
         updates.lastMaterializationId = materializationId;
      }
      await this.repository.updateSchedule(scheduleId, updates);
   }

   // ==================== HELPERS ====================

   /** Throw PackageNotFoundError if `packageName` isn't installed in the env. */
   private async assertPackageExists(
      environmentName: string,
      packageName: string,
   ): Promise<void> {
      const environment = await this.environmentStore.getEnvironment(
         environmentName,
         false,
      );
      await environment.getPackage(packageName, false);
   }

   private translateDuplicate(
      err: unknown,
      name: string,
      environmentName: string,
   ): unknown {
      if (err instanceof DuplicateScheduleNameError) {
         return new ScheduleConflictError(
            `A schedule named '${name}' already exists in environment '${environmentName}'`,
         );
      }
      return err;
   }

   private resolveEnvironmentId(environmentName: string): Promise<string> {
      return resolveEnvironmentId(this.repository, environmentName);
   }
}
