/// <reference types="bun-types" />

import { describe, expect, it } from "bun:test";
import { computeNextRun, isValidCron, isValidTimezone } from "./schedule_cron";

describe("schedule_cron", () => {
   describe("isValidCron", () => {
      it("accepts standard 5-field expressions", () => {
         expect(isValidCron("0 2 * * *")).toBe(true);
         expect(isValidCron("*/15 * * * *")).toBe(true);
         expect(isValidCron("0 0 1 1 *")).toBe(true);
      });

      it("accepts @-macros (minute-precise)", () => {
         expect(isValidCron("@hourly")).toBe(true);
         expect(isValidCron("@daily")).toBe(true);
      });

      it("rejects 6-field (seconds-precision) expressions the poller can't honor", () => {
         // Parseable by cron-parser, but the minute-grained ticker can't deliver
         // seconds precision, so we reject rather than silently round it away.
         expect(isValidCron("0 0 2 * * *")).toBe(false);
         expect(isValidCron("*/30 * * * * *")).toBe(false);
      });

      it("rejects out-of-range, garbage, and empty input", () => {
         expect(isValidCron("99 99 * * *")).toBe(false);
         expect(isValidCron("not a cron")).toBe(false);
         expect(isValidCron("")).toBe(false);
         expect(isValidCron(undefined as unknown as string)).toBe(false);
      });
   });

   describe("isValidTimezone", () => {
      it("accepts recognized IANA zones", () => {
         expect(isValidTimezone("America/New_York")).toBe(true);
         expect(isValidTimezone("UTC")).toBe(true);
         expect(isValidTimezone("Asia/Kolkata")).toBe(true);
      });

      it("rejects unknown or empty zones", () => {
         expect(isValidTimezone("Not/AZone")).toBe(false);
         expect(isValidTimezone("")).toBe(false);
         expect(isValidTimezone(undefined as unknown as string)).toBe(false);
      });
   });

   describe("computeNextRun", () => {
      const iso = (e: string, tz: string, from: string) =>
         computeNextRun(e, tz, new Date(from)).toISOString();

      it("computes the next daily run in UTC", () => {
         expect(iso("0 0 * * *", "UTC", "2026-01-01T05:00:00.000Z")).toBe(
            "2026-01-02T00:00:00.000Z",
         );
      });

      it("advances every 15 minutes", () => {
         expect(iso("*/15 * * * *", "UTC", "2026-01-01T00:00:00.000Z")).toBe(
            "2026-01-01T00:15:00.000Z",
         );
      });

      it("returns the occurrence strictly after `from` at an exact boundary", () => {
         // `from` is exactly midnight; next() must skip to the following day,
         // not return the same instant.
         expect(iso("0 0 * * *", "UTC", "2026-01-01T00:00:00.000Z")).toBe(
            "2026-01-02T00:00:00.000Z",
         );
      });

      it("honors a non-UTC timezone (EDT, daylight saving)", () => {
         // 2am America/New_York on 2026-03-11 is EDT (UTC-4) -> 06:00Z.
         expect(
            iso("0 2 * * *", "America/New_York", "2026-03-10T12:00:00.000Z"),
         ).toBe("2026-03-11T06:00:00.000Z");
      });

      it("honors standard time in the same zone (EST, winter)", () => {
         // 2am America/New_York on 2026-01-11 is EST (UTC-5) -> 07:00Z.
         expect(
            iso("0 2 * * *", "America/New_York", "2026-01-10T12:00:00.000Z"),
         ).toBe("2026-01-11T07:00:00.000Z");
      });

      it("handles a fractional-offset zone without DST (IST, +5:30)", () => {
         expect(
            iso("0 9 * * *", "Asia/Kolkata", "2026-06-15T00:00:00.000Z"),
         ).toBe("2026-06-15T03:30:00.000Z");
      });

      it("produces different instants for the same cron in different zones", () => {
         const utcNoon = iso("0 12 * * *", "UTC", "2026-06-15T00:00:00.000Z");
         const nyNoon = iso(
            "0 12 * * *",
            "America/New_York",
            "2026-06-15T00:00:00.000Z",
         );
         expect(utcNoon).toBe("2026-06-15T12:00:00.000Z");
         expect(nyNoon).toBe("2026-06-15T16:00:00.000Z");
         expect(utcNoon).not.toBe(nyNoon);
      });

      it("throws on an invalid timezone", () => {
         expect(() =>
            computeNextRun("0 0 * * *", "Not/AZone", new Date()),
         ).toThrow(/Invalid timezone/);
      });
   });
});
