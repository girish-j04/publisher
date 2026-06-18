import { BadRequestError } from "../errors";
import {
   CreateScheduleParams,
   ScheduleService,
   UpdateScheduleParams,
} from "../service/schedule_service";
import { ScheduleAction } from "../storage/DatabaseInterface";

/**
 * HTTP-facing adapter for {@link ScheduleService}. Its only job is to validate
 * the *shape* of the request body (types of each field) and translate it into
 * the service's typed params. Semantic validation — cron/timezone validity,
 * supported action types, name emptiness, target-package existence, frozen
 * config — lives in the service so every entry path shares it; the controller
 * deliberately does not duplicate it.
 *
 * Schedules are environment-scoped, so the addressing is
 * `(environmentName, scheduleId)`; the materialize target package travels in
 * the request body, not the URL.
 */
export class ScheduleController {
   constructor(private scheduleService: ScheduleService) {}

   async listSchedules(
      environmentName: string,
      options?: { limit?: number; offset?: number },
   ) {
      return this.scheduleService.listSchedules(environmentName, options);
   }

   async getSchedule(environmentName: string, scheduleId: string) {
      return this.scheduleService.getSchedule(environmentName, scheduleId);
   }

   async createSchedule(
      environmentName: string,
      body: Record<string, unknown>,
   ) {
      const params = this.parseCreateBody(body);
      return this.scheduleService.createSchedule(environmentName, params);
   }

   async updateSchedule(
      environmentName: string,
      scheduleId: string,
      body: Record<string, unknown>,
   ) {
      const params = this.parseUpdateBody(body);
      return this.scheduleService.updateSchedule(
         environmentName,
         scheduleId,
         params,
      );
   }

   async deleteSchedule(environmentName: string, scheduleId: string) {
      return this.scheduleService.deleteSchedule(environmentName, scheduleId);
   }

   async runScheduleNow(environmentName: string, scheduleId: string) {
      return this.scheduleService.runScheduleNow(environmentName, scheduleId);
   }

   // ==================== BODY PARSING ====================

   private parseCreateBody(
      body: Record<string, unknown>,
   ): CreateScheduleParams {
      if (typeof body.name !== "string") {
         throw new BadRequestError("name is required and must be a string");
      }
      if (typeof body.packageName !== "string") {
         throw new BadRequestError(
            "packageName is required and must be a string",
         );
      }
      if (typeof body.cron !== "string") {
         throw new BadRequestError("cron is required and must be a string");
      }
      const params: CreateScheduleParams = {
         name: body.name,
         packageName: body.packageName,
         cron: body.cron,
      };
      if (body.timezone !== undefined) {
         params.timezone = this.asString(body.timezone, "timezone");
      }
      if (body.enabled !== undefined) {
         params.enabled = this.asBoolean(body.enabled, "enabled");
      }
      if (body.action !== undefined) {
         params.action = this.asAction(body.action);
      }
      return params;
   }

   private parseUpdateBody(
      body: Record<string, unknown>,
   ): UpdateScheduleParams {
      const params: UpdateScheduleParams = {};
      if (body.name !== undefined) {
         params.name = this.asString(body.name, "name");
      }
      if (body.packageName !== undefined) {
         params.packageName = this.asString(body.packageName, "packageName");
      }
      if (body.cron !== undefined) {
         params.cron = this.asString(body.cron, "cron");
      }
      if (body.timezone !== undefined) {
         params.timezone = this.asString(body.timezone, "timezone");
      }
      if (body.enabled !== undefined) {
         params.enabled = this.asBoolean(body.enabled, "enabled");
      }
      if (body.action !== undefined) {
         params.action = this.asAction(body.action);
      }
      return params;
   }

   private asString(value: unknown, field: string): string {
      if (typeof value !== "string") {
         throw new BadRequestError(`${field} must be a string`);
      }
      return value;
   }

   private asBoolean(value: unknown, field: string): boolean {
      if (typeof value !== "boolean") {
         throw new BadRequestError(`${field} must be a boolean`);
      }
      return value;
   }

   private asAction(value: unknown): ScheduleAction {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
         throw new BadRequestError("action must be an object");
      }
      // The service's normalizeAction does the semantic validation (type +
      // flag types); here we only confirm it's an object envelope.
      return value as ScheduleAction;
   }
}
