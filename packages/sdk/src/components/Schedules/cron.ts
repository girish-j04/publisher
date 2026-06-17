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
   let nextRun: string | undefined;
   try {
      const interval = CronExpressionParser.parse(trimmed, {
         tz: timezone || "UTC",
      });
      nextRun = interval.next().toDate().toLocaleString();
   } catch {
      // Unknown timezone or otherwise uncomputable — keep the description and
      // just omit the next-run line rather than failing the whole preview.
   }
   return { description, nextRun };
}
