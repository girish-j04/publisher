import {
   CreateScheduleInput,
   Schedule,
   ScheduleAction,
   ScheduleRunStatus,
   UpdateScheduleInput,
} from "../DatabaseInterface";
import { DuckDBConnection } from "./DuckDBConnection";

/**
 * Thrown when creating a schedule whose `name` collides with an existing
 * schedule in the same environment. Surfaced separately from a generic DB
 * error so the service layer can translate it to a 409.
 */
export class DuplicateScheduleNameError extends Error {
   constructor(environmentId: string, name: string) {
      super(
         `Schedule '${name}' already exists in environment ${environmentId}`,
      );
      this.name = "DuplicateScheduleNameError";
   }
}

/**
 * DuckDB-backed repository for schedules.
 *
 * A Schedule is an **environment-scoped** recurring trigger (unique by
 * `(environment_id, name)`); `package_name` is the materialize target, not part
 * of the identity. The scheduler ticker reads due rows via {@link listDue};
 * CRUD mirrors the other repositories (parameterized writes, JSON round-trip
 * for `action`, TIMESTAMP -> Date mapping).
 */
export class ScheduleRepository {
   constructor(private db: DuckDBConnection) {}

   private generateId(): string {
      return `${Date.now()}-${Math.random().toString(36).substring(2, 11)}`;
   }

   private now(): Date {
      return new Date();
   }

   private iso(d: Date | null): string | null {
      return d ? d.toISOString() : null;
   }

   async list(
      environmentId: string,
      options?: { limit?: number; offset?: number },
   ): Promise<Schedule[]> {
      let sql =
         "SELECT * FROM schedules WHERE environment_id = ? ORDER BY created_at DESC";
      const params: unknown[] = [environmentId];
      if (options?.limit !== undefined) {
         sql += " LIMIT ?";
         params.push(options.limit);
      }
      if (options?.offset !== undefined) {
         sql += " OFFSET ?";
         params.push(options.offset);
      }
      const rows = await this.db.all<Record<string, unknown>>(sql, params);
      return rows.map(this.mapRow);
   }

   async getById(id: string): Promise<Schedule | null> {
      const row = await this.db.get<Record<string, unknown>>(
         "SELECT * FROM schedules WHERE id = ?",
         [id],
      );
      return row ? this.mapRow(row) : null;
   }

   async getByName(
      environmentId: string,
      name: string,
   ): Promise<Schedule | null> {
      const row = await this.db.get<Record<string, unknown>>(
         "SELECT * FROM schedules WHERE environment_id = ? AND name = ?",
         [environmentId, name],
      );
      return row ? this.mapRow(row) : null;
   }

   /**
    * Schedules eligible to fire at `now`. NULL `next_run_at` rows are excluded
    * by the `<=` comparison, so disabled-then-reenabled schedules without a
    * recomputed next run never fire by accident.
    */
   async listDue(now: Date, limit?: number): Promise<Schedule[]> {
      let sql =
         "SELECT * FROM schedules WHERE enabled = true AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at ASC";
      const params: unknown[] = [now.toISOString()];
      if (limit !== undefined) {
         sql += " LIMIT ?";
         params.push(limit);
      }
      const rows = await this.db.all<Record<string, unknown>>(sql, params);
      return rows.map(this.mapRow);
   }

   async create(input: CreateScheduleInput): Promise<Schedule> {
      const id = this.generateId();
      const iso = this.now().toISOString();
      try {
         const rows = await this.db.all<Record<string, unknown>>(
            `INSERT INTO schedules (
               id, environment_id, package_name, name, cron, timezone,
               enabled, action, next_run_at, last_run_at, last_run_status,
               last_materialization_id, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            RETURNING *`,
            [
               id,
               input.environmentId,
               input.packageName,
               input.name,
               input.cron,
               input.timezone,
               input.enabled,
               JSON.stringify(input.action),
               this.iso(input.nextRunAt),
               null,
               null,
               null,
               iso,
               iso,
            ],
         );
         return this.mapRow(rows[0]);
      } catch (err) {
         if (isUniqueViolation(err)) {
            throw new DuplicateScheduleNameError(
               input.environmentId,
               input.name,
            );
         }
         throw err;
      }
   }

   async update(id: string, updates: UpdateScheduleInput): Promise<Schedule> {
      const setClauses: string[] = [];
      const params: unknown[] = [];

      if (updates.name !== undefined) {
         setClauses.push("name = ?");
         params.push(updates.name);
      }
      if (updates.packageName !== undefined) {
         setClauses.push("package_name = ?");
         params.push(updates.packageName);
      }
      if (updates.cron !== undefined) {
         setClauses.push("cron = ?");
         params.push(updates.cron);
      }
      if (updates.timezone !== undefined) {
         setClauses.push("timezone = ?");
         params.push(updates.timezone);
      }
      if (updates.enabled !== undefined) {
         setClauses.push("enabled = ?");
         params.push(updates.enabled);
      }
      if (updates.action !== undefined) {
         setClauses.push("action = ?");
         params.push(JSON.stringify(updates.action));
      }
      if (updates.nextRunAt !== undefined) {
         setClauses.push("next_run_at = ?");
         params.push(this.iso(updates.nextRunAt));
      }
      if (updates.lastRunAt !== undefined) {
         setClauses.push("last_run_at = ?");
         params.push(this.iso(updates.lastRunAt));
      }
      if (updates.lastRunStatus !== undefined) {
         setClauses.push("last_run_status = ?");
         params.push(updates.lastRunStatus);
      }
      if (updates.lastMaterializationId !== undefined) {
         setClauses.push("last_materialization_id = ?");
         params.push(updates.lastMaterializationId);
      }

      setClauses.push("updated_at = ?");
      params.push(this.now().toISOString());
      params.push(id);

      try {
         await this.db.run(
            `UPDATE schedules SET ${setClauses.join(", ")} WHERE id = ?`,
            params,
         );
      } catch (err) {
         if (isUniqueViolation(err)) {
            // Only a name change can collide; look up the row to report which.
            const existing = await this.getById(id);
            throw new DuplicateScheduleNameError(
               existing?.environmentId ?? "?",
               updates.name ?? existing?.name ?? "?",
            );
         }
         throw err;
      }

      const updated = await this.getById(id);
      if (!updated) {
         throw new Error(`Schedule ${id} not found after update`);
      }
      return updated;
   }

   async deleteById(id: string): Promise<void> {
      await this.db.run("DELETE FROM schedules WHERE id = ?", [id]);
   }

   /**
    * Delete every schedule whose materialize *target* is `packageName`. Called
    * from the package-delete cascade so schedules pointing at a removed package
    * don't linger and fail at fire time.
    */
   async deleteByPackage(
      environmentId: string,
      packageName: string,
   ): Promise<void> {
      await this.db.run(
         "DELETE FROM schedules WHERE environment_id = ? AND package_name = ?",
         [environmentId, packageName],
      );
   }

   async deleteByEnvironmentId(environmentId: string): Promise<void> {
      await this.db.run("DELETE FROM schedules WHERE environment_id = ?", [
         environmentId,
      ]);
   }

   private mapRow(row: Record<string, unknown>): Schedule {
      let action: ScheduleAction;
      try {
         action = JSON.parse(row.action as string) as ScheduleAction;
      } catch {
         // A malformed action would make the schedule unrunnable; default to a
         // plain materialize so the row stays readable rather than throwing.
         action = { type: "materialize" };
      }

      return {
         id: row.id as string,
         environmentId: row.environment_id as string,
         packageName: row.package_name as string,
         name: row.name as string,
         cron: row.cron as string,
         timezone: row.timezone as string,
         enabled: Boolean(row.enabled),
         action,
         nextRunAt: row.next_run_at
            ? new Date(row.next_run_at as string)
            : null,
         lastRunAt: row.last_run_at
            ? new Date(row.last_run_at as string)
            : null,
         lastRunStatus:
            row.last_run_status != null
               ? (row.last_run_status as ScheduleRunStatus)
               : null,
         lastMaterializationId:
            row.last_materialization_id != null
               ? (row.last_materialization_id as string)
               : null,
         createdAt: new Date(row.created_at as string),
         updatedAt: new Date(row.updated_at as string),
      };
   }
}

/**
 * DuckDB surfaces unique-constraint violations as plain Errors. The schedules
 * table has a single unique constraint (environment_id, name), so any unique
 * violation here is a duplicate schedule name.
 */
function isUniqueViolation(err: unknown): boolean {
   if (!(err instanceof Error)) return false;
   return /duplicate key|unique constraint|violates unique/i.test(err.message);
}
