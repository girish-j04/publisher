/**
 * Generic database interface for storage abstraction
 * This allows switching between DuckDB, PostgreSQL, MySQL, etc.
 */
export interface DatabaseConnection {
   initialize(): Promise<void>;
   close(): Promise<void>;
   isInitialized(): Promise<boolean>;
}

export interface ResourceRepository {
   // Environments
   listEnvironments(): Promise<Environment[]>;
   getEnvironmentById(id: string): Promise<Environment | null>;
   getEnvironmentByName(name: string): Promise<Environment | null>;
   createEnvironment(
      environment: Omit<Environment, "id" | "createdAt" | "updatedAt">,
   ): Promise<Environment>;
   updateEnvironment(
      id: string,
      updates: Partial<Environment>,
   ): Promise<Environment>;
   deleteEnvironment(id: string): Promise<void>;

   // Packages
   listPackages(environmentId: string): Promise<Package[]>;
   getPackageById(id: string): Promise<Package | null>;
   getPackageByName(
      environmentId: string,
      name: string,
   ): Promise<Package | null>;
   createPackage(
      pkg: Omit<Package, "id" | "createdAt" | "updatedAt">,
   ): Promise<Package>;
   updatePackage(id: string, updates: Partial<Package>): Promise<Package>;
   deletePackage(id: string): Promise<void>;

   // Connections
   listConnections(environmentId: string): Promise<Connection[]>;
   getConnectionById(id: string): Promise<Connection | null>;
   getConnectionByName(
      environmentId: string,
      name: string,
   ): Promise<Connection | null>;
   createConnection(
      connection: Omit<Connection, "id" | "createdAt" | "updatedAt">,
   ): Promise<Connection>;
   updateConnection(
      id: string,
      updates: Partial<Connection>,
   ): Promise<Connection>;
   deleteConnection(id: string): Promise<void>;

   // Materializations
   listMaterializations(
      environmentId: string,
      packageName: string,
      options?: { limit?: number; offset?: number; scheduleId?: string },
   ): Promise<Materialization[]>;
   getMaterializationById(id: string): Promise<Materialization | null>;
   getActiveMaterialization(
      environmentId: string,
      packageName: string,
   ): Promise<Materialization | null>;
   createMaterialization(
      environmentId: string,
      packageName: string,
      status?: MaterializationStatus,
      metadata?: Record<string, unknown> | null,
   ): Promise<Materialization>;
   updateMaterialization(
      id: string,
      updates: {
         status?: MaterializationStatus;
         startedAt?: Date;
         completedAt?: Date;
         error?: string | null;
         metadata?: Record<string, unknown> | null;
      },
   ): Promise<Materialization>;
   deleteMaterialization(id: string): Promise<void>;

   // Schedules
   listSchedules(
      environmentId: string,
      options?: { limit?: number; offset?: number },
   ): Promise<Schedule[]>;
   getScheduleById(id: string): Promise<Schedule | null>;
   getScheduleByName(
      environmentId: string,
      name: string,
   ): Promise<Schedule | null>;
   /**
    * Schedules eligible to fire at `now`: enabled, with a non-null
    * `nextRunAt` that is at or before `now`, soonest-first. This is the query
    * the in-process scheduler ticker polls each tick.
    */
   listDueSchedules(now: Date, limit?: number): Promise<Schedule[]>;
   createSchedule(input: CreateScheduleInput): Promise<Schedule>;
   updateSchedule(id: string, updates: UpdateScheduleInput): Promise<Schedule>;
   deleteSchedule(id: string): Promise<void>;

   // Build Manifests
   listManifestEntries(
      environmentId: string,
      packageName: string,
   ): Promise<ManifestEntry[]>;
   upsertManifestEntry(
      entry: Omit<ManifestEntry, "id" | "createdAt" | "updatedAt">,
   ): Promise<ManifestEntry>;
   deleteManifestEntry(id: string): Promise<void>;
}

export interface Environment {
   id: string;
   name: string;
   path: string;
   description?: string;
   createdAt: Date;
   updatedAt: Date;
   metadata?: Record<string, unknown>;
}

export interface Package {
   id: string;
   environmentId: string;
   name: string;
   description?: string;
   manifestPath: string;
   createdAt: Date;
   updatedAt: Date;
   metadata?: Record<string, unknown>;
}

export interface Connection {
   id: string;
   environmentId: string;
   name: string;
   type: "bigquery" | "postgres" | "duckdb" | "mysql" | "snowflake" | "trino";
   config: Record<string, unknown>;
   createdAt: Date;
   updatedAt: Date;
}

export type MaterializationStatus =
   | "PENDING"
   | "RUNNING"
   | "SUCCESS"
   | "FAILED"
   | "CANCELLED";

export interface Materialization {
   id: string;
   environmentId: string;
   packageName: string;
   status: MaterializationStatus;
   startedAt: Date | null;
   completedAt: Date | null;
   error: string | null;
   metadata: Record<string, unknown> | null;
   createdAt: Date;
   updatedAt: Date;
}

/**
 * What a schedule does when it fires. Today the only action is triggering a
 * package materialization; the discriminated `type` leaves room for future
 * actions (e.g. a report) without changing the schedule envelope.
 */
export interface ScheduleAction {
   type: "materialize";
   forceRefresh?: boolean;
   autoLoadManifest?: boolean;
}

export type ScheduleRunStatus = "SUCCESS" | "FAILED" | "SKIPPED";

/**
 * A recurring trigger that fires a {@link ScheduleAction} on a cron cadence.
 * The resource is **environment-scoped** (a sibling of connections and
 * packages); `packageName` is the materialize *target*, not part of the
 * resource identity — schedules are unique by `(environmentId, name)`.
 * `nextRunAt` is the authoritative, DB-stored time the scheduler ticker
 * compares against; the `lastRun*` fields record the outcome of the most
 * recent firing for run history.
 */
export interface Schedule {
   id: string;
   environmentId: string;
   packageName: string;
   name: string;
   cron: string;
   timezone: string;
   enabled: boolean;
   action: ScheduleAction;
   nextRunAt: Date | null;
   lastRunAt: Date | null;
   lastRunStatus: ScheduleRunStatus | null;
   lastMaterializationId: string | null;
   createdAt: Date;
   updatedAt: Date;
}

export interface CreateScheduleInput {
   environmentId: string;
   packageName: string;
   name: string;
   cron: string;
   timezone: string;
   enabled: boolean;
   action: ScheduleAction;
   nextRunAt: Date | null;
}

export interface UpdateScheduleInput {
   name?: string;
   packageName?: string;
   cron?: string;
   timezone?: string;
   enabled?: boolean;
   action?: ScheduleAction;
   nextRunAt?: Date | null;
   lastRunAt?: Date | null;
   lastRunStatus?: ScheduleRunStatus | null;
   lastMaterializationId?: string | null;
}

export interface ManifestEntry {
   id: string;
   environmentId: string;
   packageName: string;
   buildId: string;
   tableName: string;
   sourceName: string;
   connectionName: string;
   createdAt: Date;
   updatedAt: Date;
}

// ==================== MANIFEST STORE ====================

export interface BuildManifestEntry {
   tableName: string;
}

export interface BuildManifest {
   entries: Record<string, BuildManifestEntry>;
   strict?: boolean;
}

/**
 * Abstraction for manifest storage. Standalone mode uses DuckDB;
 * orchestrated mode swaps in a DuckLakeManifestStore.
 */
export interface ManifestStore {
   getManifest(
      environmentId: string,
      packageName: string,
   ): Promise<BuildManifest>;
   writeEntry(
      environmentId: string,
      packageName: string,
      buildId: string,
      tableName: string,
      sourceName: string,
      connectionName: string,
   ): Promise<void>;
   deleteEntry(id: string): Promise<void>;
   listEntries(
      environmentId: string,
      packageName: string,
   ): Promise<ManifestEntry[]>;
}
