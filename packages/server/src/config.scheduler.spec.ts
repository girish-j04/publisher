import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { getSchedulerConfig } from "./config";

// Unit tests for getSchedulerConfig (F5 kill switch + poll cadence). Env-var
// driven, mirroring the other operational tunables in config.ts: sensible
// defaults, explicit overrides, and loud failure on malformed input.

describe("getSchedulerConfig", () => {
   const ENABLED = "PUBLISHER_SCHEDULER_ENABLED";
   const INTERVAL = "PUBLISHER_SCHEDULER_INTERVAL_MS";

   const saved: Record<string, string | undefined> = {};

   beforeEach(() => {
      saved[ENABLED] = process.env[ENABLED];
      saved[INTERVAL] = process.env[INTERVAL];
      delete process.env[ENABLED];
      delete process.env[INTERVAL];
   });

   afterEach(() => {
      for (const key of [ENABLED, INTERVAL]) {
         if (saved[key] === undefined) {
            delete process.env[key];
         } else {
            process.env[key] = saved[key];
         }
      }
   });

   it("defaults to enabled with a 30s interval", () => {
      expect(getSchedulerConfig()).toEqual({
         enabled: true,
         intervalMs: 30_000,
      });
   });

   it("honors an explicit interval", () => {
      process.env[INTERVAL] = "5000";
      expect(getSchedulerConfig().intervalMs).toBe(5000);
   });

   it("treats the kill switch as a boolean", () => {
      process.env[ENABLED] = "false";
      expect(getSchedulerConfig().enabled).toBe(false);

      process.env[ENABLED] = "0";
      expect(getSchedulerConfig().enabled).toBe(false);

      process.env[ENABLED] = "true";
      expect(getSchedulerConfig().enabled).toBe(true);
   });

   it("rejects an interval below the floor", () => {
      process.env[INTERVAL] = "500";
      expect(() => getSchedulerConfig()).toThrow(/must be >= 1000/);
   });

   it("throws on a non-integer interval", () => {
      process.env[INTERVAL] = "abc";
      expect(() => getSchedulerConfig()).toThrow();
   });

   it("throws on a non-boolean kill switch", () => {
      process.env[ENABLED] = "maybe";
      expect(() => getSchedulerConfig()).toThrow();
   });
});
