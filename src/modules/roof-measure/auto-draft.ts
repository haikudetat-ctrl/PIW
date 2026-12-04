import {
  buildRoofMeasurementReport,
  computeRoofEdges,
  distanceMeters,
  parseSolarForDrawing,
  percentDifference,
  planesFromSolar,
  solarSquares,
  type LatLng,
  type SolarDrawingInsight,
} from "@/domain/roof-drawing";
import {SAVED_DRAWING_VERSION, type SavedDrawing} from "./saved-drawing";

// Draws a first-draft roof for a lead's address with no person involved, the
// same way the measuring page seeds a drawing: Google Solar's roof segments
// become planes, edges are worked out, and the totals are snapshotted. The
// result is always saved as an unreviewed auto draft (roof_measurements
// origin = 'auto'); staff check it on /roof-measure before anyone quotes it.
//
// Engines: "solar" is the only one wired today. The open-data LiDAR engine
// (USGS 3DEP + building outlines, see the Nov 28 prototype) is meant to slot
// in behind the same RoofEngine shape.

export type AutoDraftEngineName = "solar" | "lidar";

export type GeocodeResult = {location: LatLng; formattedAddress: string | null};

export type SolarFetchResult =
  | {status: "success"; raw: Record<string, unknown>}
  | {status: "no_coverage"};

export type AutoDraftDeps = {
  geocode(address: string): Promise<GeocodeResult | null>;
  /** One Building Insights call. Returns "over_budget" when the monthly cap is used. */
  fetchSolar(location: LatLng, quality: "HIGH" | "MEDIUM"): Promise<SolarFetchResult | "over_budget">;
  /** Two-letter states the company draws in; others are skipped before any roof call. */
  states: readonly string[];
};

export type AutoDraftMeasurement = {
  address: string;
  latitude: number;
  longitude: number;
  solarBuildingName: string | null;
  solarImageryDate: string | null;
  solarResponse: Record<string, unknown> | null;
  drawing: SavedDrawing;
  wastePercent: number;
  totalSlopedSqft: number;
  squares: number;
  predominantPitchRise: number | null;
  lengthsFt: Record<string, number>;
  reviewFlags: string[];
};

export type AutoDraftOutcome =
  | {status: "drafted"; engine: AutoDraftEngineName; measurement: AutoDraftMeasurement}
  | {status: "not_found" | "out_of_area" | "no_coverage" | "over_budget"; engine: AutoDraftEngineName | null; detail: string};

/** Solar's building centre further than this from the address point may be a neighbour's roof. */
export const FAR_BUILDING_METERS = 25;
/** Drawn squares this far from Solar's blended squares are worth a look. */
const SQUARES_DISAGREE_PERCENT = 12;
/** The steepest predominant pitch roof_measurements accepts. */
const MAX_STORED_PITCH_RISE = 30;

function tryParseSolar(raw: unknown): SolarDrawingInsight | null {
  try {
    return parseSolarForDrawing(raw);
  } catch {
    return null;
  }
}

export function stateOf(formattedAddress: string | null): string | null {
  const match = formattedAddress?.match(/,\s*([A-Z]{2})\s+\d{5}(?:-\d{4})?(?:,|$)/);
  return match?.[1] ?? null;
}

export async function draftRoofFromAddress(deps: AutoDraftDeps, submittedAddress: string): Promise<AutoDraftOutcome> {
  const address = submittedAddress.trim();
  if (address.length < 6) return {status: "not_found", engine: null, detail: "address too short"};
  // Skip the paid geocode when the submitted address already names another state.
  const submittedState = stateOf(address);
  if (submittedState && !deps.states.includes(submittedState)) {
    return {status: "out_of_area", engine: null, detail: `outside ${deps.states.join("/")} (${submittedState})`};
  }

  const geocoded = await deps.geocode(address);
  if (!geocoded) return {status: "not_found", engine: null, detail: "address did not geocode"};
  const state = stateOf(geocoded.formattedAddress) ?? stateOf(address);
  if (!state || !deps.states.includes(state)) {
    return {status: "out_of_area", engine: null, detail: state ? `outside ${deps.states.join("/")} (${state})` : "state unknown"};
  }

  let solar = await deps.fetchSolar(geocoded.location, "HIGH");
  let quality: "HIGH" | "MEDIUM" = "HIGH";
  if (solar !== "over_budget" && solar.status === "no_coverage") {
    solar = await deps.fetchSolar(geocoded.location, "MEDIUM");
    quality = "MEDIUM";
  }
  if (solar === "over_budget") return {status: "over_budget", engine: "solar", detail: "monthly Solar cap reached"};
  if (solar.status === "no_coverage") return {status: "no_coverage", engine: "solar", detail: "no Solar roof data"};

  const insight = tryParseSolar(solar.raw);
  if (!insight) return {status: "no_coverage", engine: "solar", detail: "Solar returned no roof segment geometry"};
  const planes = planesFromSolar(insight);
  if (planes.length === 0) return {status: "no_coverage", engine: "solar", detail: "Solar segments too small to draw"};

  const origin = insight.center;
  const drawing: SavedDrawing = {version: SAVED_DRAWING_VERSION, planes, overrides: {}, pairModes: {}, imagery: "nj2025"};
  const edges = computeRoofEdges(origin, planes, drawing.overrides, drawing.pairModes);
  const report = buildRoofMeasurementReport(origin, planes, edges);

  const flags: string[] = [];
  const offset = distanceMeters(geocoded.location, origin);
  if (offset > FAR_BUILDING_METERS) {
    flags.push(`Solar's building is ${Math.round(offset)} m from the address point; make sure it's the right house.`);
  }
  if (quality === "MEDIUM") flags.push("Solar had only medium-quality imagery here.");
  const blended = solarSquares(insight).blendedSquares;
  const gap = percentDifference(report.squares, blended);
  if (gap !== null && Math.abs(gap) > SQUARES_DISAGREE_PERCENT) {
    flags.push(`Drawn squares (${report.squares.toFixed(1)}) and Solar's blended squares (${blended.toFixed(1)}) differ by ${Math.round(Math.abs(gap))}%.`);
  }
  if (report.reviewEdgeCount > 0) flags.push(`${report.reviewEdgeCount} edge${report.reviewEdgeCount === 1 ? "" : "s"} need a kind checked.`);
  if (report.possibleWallPlaneIds.length > 0) flags.push("A very steep plane may be a wall.");
  // roof_measurements only takes a predominant pitch of 0 to 30/12; anything
  // steeper is a wall or a bad segment, so leave it blank for staff to set.
  const pitchRise = report.predominantPitchRise;
  const storedPitchRise = pitchRise !== null && Number.isInteger(pitchRise) && pitchRise >= 0 && pitchRise <= MAX_STORED_PITCH_RISE ? pitchRise : null;
  if (pitchRise !== null && storedPitchRise === null) flags.push("The main roof pitch came out steeper than 30/12; set it by hand.");
  if (insight.imageryDate && insight.imageryDate < "2020-01-01") flags.push(`Solar imagery is from ${insight.imageryDate.slice(0, 4)}; the roof may have changed.`);

  return {
    status: "drafted",
    engine: "solar",
    measurement: {
      address: geocoded.formattedAddress ?? address,
      latitude: origin.lat,
      longitude: origin.lng,
      solarBuildingName: insight.buildingName,
      solarImageryDate: insight.imageryDate,
      solarResponse: solar.raw,
      drawing,
      wastePercent: report.suggestedWastePercent,
      totalSlopedSqft: report.totalSlopedSqft,
      squares: report.squares,
      predominantPitchRise: storedPitchRise,
      lengthsFt: report.lengthsFt,
      reviewFlags: flags,
    },
  };
}
