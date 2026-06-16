import { CronExpressionParser } from "cron-parser";

/**
 * Pure cron helpers for the scheduler: validate a cron expression, validate an
 * IANA timezone, and compute the next fire time after a given instant.
 *
 * The DB-poll scheduler stores an authoritative `nextRunAt` per schedule rather
 * than registering in-memory cron tasks, so the one thing it needs from a cron
 * library is "given this expression and timezone, when does it next fire after
 * T?". cron-parser is the single engine used for both validation and that
 * computation, so anything `isValidCron` accepts is guaranteed computable by
 * `computeNextRun` (no risk of two validators disagreeing).
 */

/**
 * True if `timezone` is a recognized IANA zone (e.g. "America/New_York",
 * "UTC"). Intl throws a RangeError for unknown zones; we treat that as invalid.
 * Validated up front because cron-parser only surfaces a bad zone lazily, when
 * `next()` is evaluated, with a cryptic message.
 */
export function isValidTimezone(timezone: string): boolean {
   if (!timezone || typeof timezone !== "string") {
      return false;
   }
   try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone });
      return true;
   } catch {
      return false;
   }
}

/**
 * True if `expression` is a cron expression cron-parser can parse (5-field, or
 * 6-field with a leading seconds column). Out-of-range fields and unparseable
 * input return false.
 */
export function isValidCron(expression: string): boolean {
   if (!expression || typeof expression !== "string") {
      return false;
   }
   try {
      CronExpressionParser.parse(expression);
      return true;
   } catch {
      return false;
   }
}

/**
 * The next time `expression` fires strictly after `from`, interpreted in
 * `timezone`, returned as a UTC `Date`. Throws if the timezone or expression is
 * invalid — callers (the service layer) should validate with
 * {@link isValidCron} / {@link isValidTimezone} first and translate failures to
 * a 400.
 */
export function computeNextRun(
   expression: string,
   timezone: string,
   from: Date,
): Date {
   if (!isValidTimezone(timezone)) {
      throw new Error(`Invalid timezone: ${timezone}`);
   }
   const interval = CronExpressionParser.parse(expression, {
      currentDate: from,
      tz: timezone,
   });
   return interval.next().toDate();
}
