// Production job costing: the direct cost of one roofing job, assembled from
// its measurement, its supplier paperwork and what the production manager
// adds or corrects. Everything here is deterministic and integer: money is
// cents, roof area is whole square feet. Reading documents happens elsewhere;
// this file only does the arithmetic and says what is missing.

export const SQUARE_FEET_PER_SQUARE = 100;

// -----------------------------------------------------------------------------
// Labor rate schedules
// -----------------------------------------------------------------------------

// "proportional_by_pitch": each pitch's area is paid at that pitch's rate.
// "whole_job_at_steepest": one qualifying steep area moves the whole job to
// the steep rate. Which one a contractor uses is a business rule, so the
// schedule carries it and every calculation records which was applied.
export const LABOR_METHODS = ["proportional_by_pitch", "whole_job_at_steepest"] as const;
export type LaborMethod = (typeof LABOR_METHODS)[number];

// Tiers are ordered shallow to steep. A tier covers pitches up to and
// including maxPitch12; the last tier has no ceiling.
export type LaborRateTier = { maxPitch12: number | null; rateCentsPerSquare: number };

export type LaborRateSchedule = {
  id: string;
  version: number;
  // Inclusive ISO date (YYYY-MM-DD) the schedule starts applying to work.
  effectiveFrom: string;
  method: LaborMethod;
  // False until the contractor has confirmed the method. Shown with every
  // labor figure it produced.
  methodConfirmed: boolean;
  tiers: LaborRateTier[];
};

export function assertValidSchedule(schedule: LaborRateSchedule): void {
  const { tiers } = schedule;
  if (tiers.length === 0) throw new Error("A labor schedule needs at least one tier");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(schedule.effectiveFrom)) throw new Error("effectiveFrom must be YYYY-MM-DD");
  tiers.forEach((tier, index) => {
    if (!Number.isSafeInteger(tier.rateCentsPerSquare) || tier.rateCentsPerSquare < 0) {
      throw new Error("Labor rates are whole cents per square");
    }
    const last = index === tiers.length - 1;
    if (last !== (tier.maxPitch12 === null)) throw new Error("Only the last tier is open-ended");
    const previous = tiers[index - 1]?.maxPitch12;
    if (tier.maxPitch12 !== null && previous != null && tier.maxPitch12 <= previous) {
      throw new Error("Tiers must be ordered from shallow to steep");
    }
  });
}

// The schedule in force on a date: the latest one that had started by then.
// Later versions win when two start on the same day.
export function scheduleInForce(schedules: LaborRateSchedule[], onDate: string): LaborRateSchedule | null {
  return schedules
    .filter((schedule) => schedule.effectiveFrom <= onDate)
    .sort((left, right) =>
      right.effectiveFrom.localeCompare(left.effectiveFrom) || right.version - left.version)[0] ?? null;
}

function tierIndexFor(schedule: LaborRateSchedule, pitch12: number): number {
  const index = schedule.tiers.findIndex((tier) => tier.maxPitch12 === null || pitch12 <= tier.maxPitch12);
  return index === -1 ? schedule.tiers.length - 1 : index;
}

// -----------------------------------------------------------------------------
// Labor
// -----------------------------------------------------------------------------

// Measured roof area by pitch, as Roofr reports it. Never waste-adjusted.
export type PitchArea = { pitch12: number; areaSqft: number };

export type LaborLine = {
  pitch12: number;
  areaSqft: number;
  rateCentsPerSquare: number;
  amountCents: number;
};

export type LaborFlag =
  // The pitch table does not add up to the report's total roof area.
  | "pitch_area_mismatch"
  // Part of the roof is 2/12 or flatter, which is usually a different system.
  | "low_slope_area"
  // The schedule's method has not been confirmed by the contractor.
  | "method_unconfirmed";

export type LaborEstimate = {
  scheduleId: string;
  scheduleVersion: number;
  method: LaborMethod;
  lines: LaborLine[];
  billableSqft: number;
  amountCents: number;
  flags: LaborFlag[];
};

const LOW_SLOPE_MAX_PITCH_12 = 2;
// Roofr rounds each pitch's area, so the table can miss the total slightly.
const PITCH_TABLE_TOLERANCE = 0.02;

// Half-cents round away from zero. The inputs are integers, so this is exact.
function centsFor(areaSqft: number, rateCentsPerSquare: number): number {
  const scaled = areaSqft * rateCentsPerSquare;
  const quotient = Math.trunc(scaled / SQUARE_FEET_PER_SQUARE);
  const remainder = scaled - quotient * SQUARE_FEET_PER_SQUARE;
  return remainder * 2 >= SQUARE_FEET_PER_SQUARE ? quotient + 1 : quotient;
}

export function estimateLabor(input: {
  schedule: LaborRateSchedule;
  pitchArea: PitchArea[];
  // The report's total roof area, when it states one, to check the table.
  measuredTotalSqft?: number | null;
}): LaborEstimate {
  const { schedule } = input;
  assertValidSchedule(schedule);
  const rows = input.pitchArea.filter((row) => row.areaSqft > 0);
  for (const row of rows) {
    if (!Number.isSafeInteger(row.areaSqft)) throw new Error("Roof area is whole square feet");
    if (!Number.isFinite(row.pitch12) || row.pitch12 < 0) throw new Error("Pitch is rise over 12");
  }
  if (rows.length === 0) throw new Error("Labor needs measured area by pitch");

  const steepestTier = Math.max(...rows.map((row) => tierIndexFor(schedule, row.pitch12)));
  const lines = [...rows]
    .sort((left, right) => left.pitch12 - right.pitch12)
    .map((row) => {
      const tier = schedule.method === "whole_job_at_steepest"
        ? steepestTier
        : tierIndexFor(schedule, row.pitch12);
      const rateCentsPerSquare = schedule.tiers[tier].rateCentsPerSquare;
      return {
        pitch12: row.pitch12,
        areaSqft: row.areaSqft,
        rateCentsPerSquare,
        amountCents: centsFor(row.areaSqft, rateCentsPerSquare),
      };
    });

  const billableSqft = lines.reduce((sum, line) => sum + line.areaSqft, 0);
  const flags: LaborFlag[] = [];
  const total = input.measuredTotalSqft;
  if (total != null && total > 0 && Math.abs(billableSqft - total) / total > PITCH_TABLE_TOLERANCE) {
    flags.push("pitch_area_mismatch");
  }
  if (lines.some((line) => line.pitch12 <= LOW_SLOPE_MAX_PITCH_12)) flags.push("low_slope_area");
  if (!schedule.methodConfirmed) flags.push("method_unconfirmed");

  return {
    scheduleId: schedule.id,
    scheduleVersion: schedule.version,
    method: schedule.method,
    lines,
    billableSqft,
    amountCents: lines.reduce((sum, line) => sum + line.amountCents, 0),
    flags,
  };
}

// -----------------------------------------------------------------------------
// Cost assembly
// -----------------------------------------------------------------------------

export const COST_CATEGORIES = ["materials", "labor", "other"] as const;
export type CostCategory = (typeof COST_CATEGORIES)[number];

// How far a figure can be trusted: calculated from rates or an order,
// billed by the supplier or subcontractor, or checked by the manager.
export const COST_BASES = ["estimated", "invoiced", "verified"] as const;
export type CostBasis = (typeof COST_BASES)[number];

// A cost of zero, a cost nobody knows yet and a cost that does not apply to
// this job are three different facts and are never collapsed.
export type CostAmount =
  | { state: "known"; cents: number; basis: CostBasis }
  | { state: "unknown" }
  | { state: "not_applicable" };

export type CostItem = {
  key: string;
  category: CostCategory;
  label: string;
  amount: CostAmount;
};

export type CategoryTotal = {
  knownCents: number;
  estimatedCents: number;
  invoicedCents: number;
  verifiedCents: number;
  unknownItems: string[];
};

export type CostSummary = {
  byCategory: Record<CostCategory, CategoryTotal>;
  // Sum of every known amount. Credits and returns are negative items.
  totalKnownCents: number;
  // "complete" only when nothing is unknown.
  completeness: "complete" | "incomplete";
  unknownItems: string[];
  centsPerSquare: number | null;
};

export function summarizeCosts(items: CostItem[], billableSqft: number | null): CostSummary {
  const empty = (): CategoryTotal => ({
    knownCents: 0,
    estimatedCents: 0,
    invoicedCents: 0,
    verifiedCents: 0,
    unknownItems: [],
  });
  const byCategory: Record<CostCategory, CategoryTotal> = {
    materials: empty(),
    labor: empty(),
    other: empty(),
  };

  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.key)) throw new Error(`Cost item ${item.key} is counted twice`);
    seen.add(item.key);
    const bucket = byCategory[item.category];
    if (item.amount.state === "unknown") {
      bucket.unknownItems.push(item.key);
    } else if (item.amount.state === "known") {
      if (!Number.isSafeInteger(item.amount.cents)) throw new Error("Costs are whole cents");
      bucket.knownCents += item.amount.cents;
      bucket[`${item.amount.basis}Cents`] += item.amount.cents;
    }
  }

  const totalKnownCents = COST_CATEGORIES.reduce((sum, category) => sum + byCategory[category].knownCents, 0);
  const unknownItems = COST_CATEGORIES.flatMap((category) => byCategory[category].unknownItems);
  return {
    byCategory,
    totalKnownCents,
    completeness: unknownItems.length === 0 ? "complete" : "incomplete",
    unknownItems,
    centsPerSquare: billableSqft && billableSqft > 0
      ? Math.round((totalKnownCents * SQUARE_FEET_PER_SQUARE) / billableSqft)
      : null,
  };
}

// -----------------------------------------------------------------------------
// Review lifecycle
// -----------------------------------------------------------------------------

export const COSTING_STATUSES = [
  "awaiting_documents",
  "processing",
  "missing_information",
  "ready_for_review",
  "under_review",
  "approved",
  "reopened",
] as const;
export type CostingStatus = (typeof COSTING_STATUSES)[number];

// The status the system would give a job on its own. A manager's states
// (under_review, approved) are only left by a manager's action or by new
// paperwork arriving after approval, which reopens the job.
export function automaticStatus(input: {
  current: CostingStatus | null;
  hasMeasurement: boolean;
  supplierDocuments: number;
  documentsInFlight: number;
  openExceptions: number;
  newEvidenceSinceApproval: boolean;
}): CostingStatus {
  if (input.current === "approved") return input.newEvidenceSinceApproval ? "reopened" : "approved";
  if (input.current === "under_review" || input.current === "reopened") return input.current;
  if (input.documentsInFlight > 0) return "processing";
  if (!input.hasMeasurement && input.supplierDocuments === 0) return "awaiting_documents";
  if (!input.hasMeasurement || input.supplierDocuments === 0 || input.openExceptions > 0) {
    return "missing_information";
  }
  return "ready_for_review";
}
