import { describe, expect, it } from "bun:test";
import {
   CRON_PRESETS,
   CUSTOM_FREQUENCY,
   frequencyFor,
   isValidTimezone,
   previewCron,
} from "./cron";

describe("cron presets", () => {
   it("every preset is a valid, describable, schedulable cron", () => {
      for (const preset of CRON_PRESETS) {
         const result = previewCron(preset.cron, "UTC");
         expect(result.error).toBeUndefined();
         expect(result.description).toBeTruthy();
         expect(result.nextRun).toBeTruthy();
      }
   });

   it("round-trips a preset cron back to its dropdown value", () => {
      for (const preset of CRON_PRESETS) {
         expect(frequencyFor(preset.cron)).toBe(preset.cron);
      }
   });
});

describe("frequencyFor", () => {
   it("maps a non-preset cron to Custom", () => {
      // A valid cron that isn't one of the presets.
      expect(frequencyFor("0 3 * * 1")).toBe(CUSTOM_FREQUENCY);
   });

   it("ignores surrounding whitespace when matching a preset", () => {
      expect(frequencyFor("  0 2 * * *  ")).toBe("0 2 * * *");
   });

   it("treats an empty string as Custom", () => {
      expect(frequencyFor("")).toBe(CUSTOM_FREQUENCY);
   });
});

describe("previewCron", () => {
   it("describes a valid cron and computes a next run", () => {
      const result = previewCron("*/15 * * * *", "UTC");
      expect(result.error).toBeUndefined();
      expect(typeof result.description).toBe("string");
      expect(result.description!.length).toBeGreaterThan(0);
      expect(typeof result.nextRun).toBe("string");
      expect(result.nextRun!.length).toBeGreaterThan(0);
   });

   it("returns an empty preview for an empty expression", () => {
      expect(previewCron("", "UTC")).toEqual({});
      expect(previewCron("   ", "UTC")).toEqual({});
   });

   it("rejects a 6-field (seconds) cron, mirroring the server", () => {
      const result = previewCron("0 0 2 * * *", "UTC");
      expect(result.error).toMatch(/6-field|seconds/i);
      expect(result.description).toBeUndefined();
   });

   it("reports an unparseable expression as an error, not a crash", () => {
      const result = previewCron("not a cron", "UTC");
      expect(result.error).toBeTruthy();
      expect(result.description).toBeUndefined();
   });

   it("errors on an unknown timezone, mirroring the server's 400", () => {
      // Previously this silently omitted the next run; now a bad zone is a hard
      // error so the form blocks submit instead of deferring to a server 400.
      const result = previewCron("0 2 * * *", "Not/AZone");
      expect(result.error).toMatch(/timezone/i);
      expect(result.nextRun).toBeUndefined();
   });

   it("treats an empty timezone as UTC (no error)", () => {
      const result = previewCron("0 2 * * *", "");
      expect(result.error).toBeUndefined();
      expect(result.nextRun).toBeTruthy();
   });

   it("computes a next run for a valid IANA timezone", () => {
      const result = previewCron("0 2 * * *", "America/New_York");
      expect(result.error).toBeUndefined();
      expect(result.nextRun).toBeTruthy();
   });
});

describe("isValidTimezone", () => {
   it("accepts known IANA zones and UTC", () => {
      expect(isValidTimezone("UTC")).toBe(true);
      expect(isValidTimezone("America/New_York")).toBe(true);
   });

   it("rejects unknown zones and empty input", () => {
      expect(isValidTimezone("Not/AZone")).toBe(false);
      expect(isValidTimezone("Mars/Phobos")).toBe(false);
      expect(isValidTimezone("")).toBe(false);
      expect(isValidTimezone("   ")).toBe(false);
   });
});
