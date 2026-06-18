import { describe, expect, it } from "bun:test";
import { Materialization, MaterializationStatusEnum } from "../../client";
import { isLatestRunActive } from "./runStatus";

/** Minimal Materialization row carrying just the status the predicate reads. */
function run(status: MaterializationStatusEnum): Materialization {
   return { status } as Materialization;
}

describe("isLatestRunActive", () => {
   it("treats an empty list as not active (stops polling)", () => {
      expect(isLatestRunActive([])).toBe(false);
   });

   it("is active while the newest run is RUNNING", () => {
      expect(isLatestRunActive([run(MaterializationStatusEnum.Running)])).toBe(
         true,
      );
   });

   it("is active while the newest run is PENDING", () => {
      expect(isLatestRunActive([run(MaterializationStatusEnum.Pending)])).toBe(
         true,
      );
   });

   it("is not active once the newest run has SUCCEEDED", () => {
      expect(isLatestRunActive([run(MaterializationStatusEnum.Success)])).toBe(
         false,
      );
   });

   it("is not active once the newest run has FAILED", () => {
      expect(isLatestRunActive([run(MaterializationStatusEnum.Failed)])).toBe(
         false,
      );
   });

   it("is not active once the newest run was CANCELLED", () => {
      expect(
         isLatestRunActive([run(MaterializationStatusEnum.Cancelled)]),
      ).toBe(false);
   });

   it("reads only the newest (first) row, ignoring older terminal runs", () => {
      // Newest-first ordering: an in-flight run on top, a prior success below.
      const rows = [
         run(MaterializationStatusEnum.Running),
         run(MaterializationStatusEnum.Success),
      ];
      expect(isLatestRunActive(rows)).toBe(true);
   });
});
