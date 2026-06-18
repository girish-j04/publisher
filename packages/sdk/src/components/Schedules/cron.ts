import { CronExpressionParser } from "cron-parser";
import cronstrue from "cronstrue";

/** A named cadence that maps to a cron expression for the frequency dropdown. */
export interface CronPreset {
   label: string;
   cron: string;
}

export const CRON_PRESETS: CronPreset[] = [
   { label: "Every 15 minutes", cron: "*/15 * * * *" },
   { label: "Every hour", cron: "0 * * * *" },
   { label: "Every day at 2:00 AM", cron: "0 2 * * *" },
   { label: "Every weekday at 9:00 AM", cron: "0 9 * * 1-5" },
   { label: "Weekly on Monday at 2:00 AM", cron: "0 2 * * 1" },
];

/** Sentinel value for the "Custom…" frequency option. */
export const CUSTOM_FREQUENCY = "__custom__";

/**
 * Pick the frequency-dropdown value for a cron: the matching preset's cron, or
 * {@link CUSTOM_FREQUENCY} when it doesn't correspond to a preset.
 */
export function frequencyFor(cron: string): string {
   const trimmed = cron.trim();
   return CRON_PRESETS.some((p) => p.cron === trimmed)
      ? trimmed
      : CUSTOM_FREQUENCY;
}

export interface CronPreview {
   description?: string;
   nextRun?: string;
   error?: string;
}

/**
 * Whether `timezone` is a zone the runtime understands. Mirrors the server's
 * check (`Intl.DateTimeFormat` throws on unknown zones) so the form rejects the
 * same values the API would 400 on, rather than letting the user submit a bad
 * zone and discover it server-side.
 */
export function isValidTimezone(timezone: string): boolean {
   const trimmed = timezone.trim();
   if (!trimmed) return false;
   try {
      new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
      return true;
   } catch {
      return false;
   }
}

/**
 * Plain-English description + next fire time for `cron`, interpreted in
 * `timezone`. Pure/synchronous so the form can render it live as the user
 * types. Mirrors the server's validation (rejects 6-field seconds crons) so the
 * preview never promises a precision the scheduler won't honor.
 */
export function previewCron(cron: string, timezone: string): CronPreview {
   const trimmed = cron.trim();
   if (!trimmed) return {};
   if (!trimmed.startsWith("@") && trimmed.split(/\s+/).length >= 6) {
      return {
         error: "Seconds-precision (6-field) crons aren't supported — use 5 fields.",
      };
   }
   let description: string;
   try {
      description = cronstrue.toString(trimmed, {
         throwExceptionOnParseError: true,
         verbose: false,
      });
   } catch {
      return { error: "Not a valid cron expression." };
   }
   // Empty timezone is allowed — it defaults to UTC server-side (see toRequest).
   // A non-empty but unknown zone is a hard error so the form blocks submit
   // instead of deferring to a server 400.
   const tz = timezone.trim() || "UTC";
   if (!isValidTimezone(tz)) {
      return {
         error: `Unknown timezone "${tz}". Use an IANA name like UTC or America/New_York.`,
      };
   }
   let nextRun: string | undefined;
   try {
      const interval = CronExpressionParser.parse(trimmed, { tz });
      nextRun = interval.next().toDate().toLocaleString();
   } catch {
      // Cron is valid and tz is known, but the next run was still uncomputable —
      // keep the description and just omit the next-run line.
   }
   return { description, nextRun };
}
