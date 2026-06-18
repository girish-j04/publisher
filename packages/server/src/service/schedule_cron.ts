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
 * True if `expression` is a cron expression the scheduler can honor.
 *
 * Accepts standard 5-field crons (`m h dom mon dow`) and `@`-macros
 * (`@hourly`, `@daily`, …) — both minute-precise. **Rejects 6-field crons**
 * (those carrying a leading seconds column): the ticker polls at a
 * minute-or-coarser cadence, so a seconds field implies a sub-minute precision
 * we cannot deliver. Rejecting it here (a 400 at the API) makes the contract
 * — "we honor minute-precision cron" — explicit rather than silently accepting
 * a precision the poller would round away. Out-of-range fields and unparseable
 * input also return false.
 */
export function isValidCron(expression: string): boolean {
   if (!expression || typeof expression !== "string") {
      return false;
   }
   try {
      CronExpressionParser.parse(expression);
   } catch {
      return false;
   }
   // Macros (single `@…` token) and 5-field crons are fine; a 6th field is the
   // seconds column, which we deliberately don't support.
   const trimmed = expression.trim();
   if (!trimmed.startsWith("@") && trimmed.split(/\s+/).length >= 6) {
      return false;
   }
   return true;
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
