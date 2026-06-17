import { Materialization } from "../../client";
import { isActiveStatus } from "../Materializations/utils";

/** How often to poll a freshly-triggered schedule run for live build status. */
export const SCHEDULE_RUN_POLL_MS = 3000;

/**
 * Given a single schedule's runs newest-first (the `?scheduleId=` materialization
 * list), is its most recent run still in flight (PENDING/RUNNING)?
 *
 * Run-now awaits both create + start before it resolves, so by the time we begin
 * watching the run provably exists in the store. An empty list therefore means
 * "no run to watch" (a transient read race or nothing triggered) — we return
 * false to stop polling rather than risk an unbounded loop, accepting that the
 * brief "Running" indicator may be skipped in that rare case.
 */
export function isLatestRunActive(rows: Materialization[]): boolean {
   if (rows.length === 0) return false;
   return isActiveStatus(rows[0].status);
}
