import { describe, expect, it } from "vitest";
import {
  assertValidSchedule,
  automaticStatus,
  estimateLabor,
  scheduleInForce,
  summarizeCosts,
  type CostItem,
  type LaborRateSchedule,
} from "./job-costing";

const allSeason: LaborRateSchedule = {
  id: "all-season-2026",
  version: 1,
  effectiveFrom: "2026-01-01",
  method: "proportional_by_pitch",
  methodConfirmed: false,
  tiers: [
    { maxPitch12: 8, rateCentsPerSquare: 12_000 },
    { maxPitch12: null, rateCentsPerSquare: 14_500 },
  ],
};

describe("estimateLabor", () => {
  it("pays each pitch at its own rate: 20 squares at 6/12 and 10 at 10/12 is $3,850", () => {
    const labor = estimateLabor({
      schedule: allSeason,
      pitchArea: [{ pitch12: 10, areaSqft: 1000 }, { pitch12: 6, areaSqft: 2000 }],
    });
    expect(labor.lines).toEqual([
      { pitch12: 6, areaSqft: 2000, rateCentsPerSquare: 12_000, amountCents: 240_000 },
      { pitch12: 10, areaSqft: 1000, rateCentsPerSquare: 14_500, amountCents: 145_000 },
    ]);
    expect(labor.amountCents).toBe(385_000);
    expect(labor.billableSqft).toBe(3000);
  });

  it("treats exactly 8/12 as standard and anything above it as steep", () => {
    const at = (pitch12: number) =>
      estimateLabor({ schedule: allSeason, pitchArea: [{ pitch12, areaSqft: 100 }] }).amountCents;
    expect(at(8)).toBe(12_000);
    expect(at(8.5)).toBe(14_500);
    expect(at(9)).toBe(14_500);
  });

  it("prices an entirely steep roof at the steep rate", () => {
    const labor = estimateLabor({ schedule: allSeason, pitchArea: [{ pitch12: 12, areaSqft: 2450 }] });
    expect(labor.amountCents).toBe(355_250);
  });

  it("moves the whole job to the steep rate when the schedule says so", () => {
    const labor = estimateLabor({
      schedule: { ...allSeason, method: "whole_job_at_steepest" },
      pitchArea: [{ pitch12: 6, areaSqft: 2000 }, { pitch12: 10, areaSqft: 1000 }],
    });
    expect(labor.amountCents).toBe(435_000);
    expect(labor.method).toBe("whole_job_at_steepest");
  });

  it("rounds partial squares to the cent and never drifts", () => {
    // 1,233 sqft at $145.00 is $1,787.85; 7 sqft at $120.05 is $8.4035.
    expect(estimateLabor({ schedule: allSeason, pitchArea: [{ pitch12: 9, areaSqft: 1233 }] }).amountCents)
      .toBe(178_785);
    const odd = { ...allSeason, tiers: [{ maxPitch12: null, rateCentsPerSquare: 12_005 }] };
    expect(estimateLabor({ schedule: odd, pitchArea: [{ pitch12: 4, areaSqft: 7 }] }).amountCents).toBe(840);
    expect(estimateLabor({ schedule: odd, pitchArea: [{ pitch12: 4, areaSqft: 10 }] }).amountCents).toBe(1201);
  });

  it("flags an unconfirmed method, low-slope area and a pitch table that misses the total", () => {
    const labor = estimateLabor({
      schedule: allSeason,
      pitchArea: [{ pitch12: 1, areaSqft: 300 }, { pitch12: 6, areaSqft: 2000 }, { pitch12: 7, areaSqft: 0 }],
      measuredTotalSqft: 2600,
    });
    expect(labor.flags).toEqual(["pitch_area_mismatch", "low_slope_area", "method_unconfirmed"]);
    expect(labor.lines).toHaveLength(2);

    const clean = estimateLabor({
      schedule: { ...allSeason, methodConfirmed: true },
      pitchArea: [{ pitch12: 6, areaSqft: 2000 }],
      measuredTotalSqft: 2010,
    });
    expect(clean.flags).toEqual([]);
  });

  it("refuses to price a job with no measured pitch area", () => {
    expect(() => estimateLabor({ schedule: allSeason, pitchArea: [] })).toThrow(/measured area/);
    expect(() => estimateLabor({ schedule: allSeason, pitchArea: [{ pitch12: 6, areaSqft: 12.5 }] }))
      .toThrow(/whole square feet/);
  });
});

describe("labor schedules", () => {
  it("picks the schedule in force on the work date", () => {
    const next = { ...allSeason, id: "all-season-2027", version: 2, effectiveFrom: "2027-01-01" };
    expect(scheduleInForce([allSeason, next], "2026-12-31")?.id).toBe("all-season-2026");
    expect(scheduleInForce([allSeason, next], "2027-01-01")?.id).toBe("all-season-2027");
    expect(scheduleInForce([allSeason, next], "2025-06-01")).toBeNull();
  });

  it("rejects schedules whose tiers are out of order or open-ended in the middle", () => {
    expect(() => assertValidSchedule({ ...allSeason, tiers: [] })).toThrow();
    expect(() => assertValidSchedule({
      ...allSeason,
      tiers: [{ maxPitch12: null, rateCentsPerSquare: 1 }, { maxPitch12: 8, rateCentsPerSquare: 2 }],
    })).toThrow();
    expect(() => assertValidSchedule({
      ...allSeason,
      tiers: [
        { maxPitch12: 8, rateCentsPerSquare: 1 },
        { maxPitch12: 6, rateCentsPerSquare: 2 },
        { maxPitch12: null, rateCentsPerSquare: 3 },
      ],
    })).toThrow();
  });
});

describe("summarizeCosts", () => {
  const items: CostItem[] = [
    { key: "srs-1", category: "materials", label: "SRS invoice", amount: { state: "known", cents: 812_345, basis: "invoiced" } },
    { key: "srs-credit", category: "materials", label: "SRS return", amount: { state: "known", cents: -21_000, basis: "invoiced" } },
    { key: "labor", category: "labor", label: "Install labor", amount: { state: "known", cents: 385_000, basis: "estimated" } },
    { key: "permit", category: "other", label: "Permit", amount: { state: "known", cents: 0, basis: "verified" } },
    { key: "dumpster", category: "other", label: "Dumpster", amount: { state: "unknown" } },
    { key: "equipment", category: "other", label: "Equipment rental", amount: { state: "not_applicable" } },
  ];

  it("nets credits, keeps estimated and invoiced apart and reports cost per square", () => {
    const summary = summarizeCosts(items, 3000);
    expect(summary.byCategory.materials.knownCents).toBe(791_345);
    expect(summary.byCategory.materials.invoicedCents).toBe(791_345);
    expect(summary.byCategory.labor.estimatedCents).toBe(385_000);
    expect(summary.totalKnownCents).toBe(1_176_345);
    expect(summary.centsPerSquare).toBe(39_212);
  });

  it("keeps zero, unknown and not applicable apart", () => {
    const summary = summarizeCosts(items, 3000);
    expect(summary.completeness).toBe("incomplete");
    expect(summary.unknownItems).toEqual(["dumpster"]);
    expect(summary.byCategory.other.verifiedCents).toBe(0);

    const resolved = summarizeCosts(items.filter((item) => item.key !== "dumpster"), null);
    expect(resolved.completeness).toBe("complete");
    expect(resolved.centsPerSquare).toBeNull();
  });

  it("refuses to count the same item twice", () => {
    expect(() => summarizeCosts([items[0], items[0]], 3000)).toThrow(/counted twice/);
  });
});

describe("automaticStatus", () => {
  const base = {
    current: null,
    hasMeasurement: true,
    supplierDocuments: 2,
    documentsInFlight: 0,
    openExceptions: 0,
    newEvidenceSinceApproval: false,
  } as const;

  it("walks a clean job to ready for review", () => {
    expect(automaticStatus({ ...base, hasMeasurement: false, supplierDocuments: 0 })).toBe("awaiting_documents");
    expect(automaticStatus({ ...base, documentsInFlight: 1 })).toBe("processing");
    expect(automaticStatus({ ...base, hasMeasurement: false })).toBe("missing_information");
    expect(automaticStatus({ ...base, openExceptions: 1 })).toBe("missing_information");
    expect(automaticStatus(base)).toBe("ready_for_review");
  });

  it("never takes a job out of a manager's hands, and reopens an approved job only on new paperwork", () => {
    expect(automaticStatus({ ...base, current: "under_review", documentsInFlight: 3 })).toBe("under_review");
    expect(automaticStatus({ ...base, current: "approved" })).toBe("approved");
    expect(automaticStatus({ ...base, current: "approved", newEvidenceSinceApproval: true })).toBe("reopened");
    expect(automaticStatus({ ...base, current: "reopened", openExceptions: 2 })).toBe("reopened");
  });
});
