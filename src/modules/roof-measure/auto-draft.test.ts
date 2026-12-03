import {describe, expect, test, vi} from "vitest";
import {toLatLng} from "@/domain/roof-drawing";
import {draftRoofFromAddress, stateOf, type AutoDraftDeps} from "./auto-draft";
import {savedDrawingSchema} from "./saved-drawing";

const origin = {lat: 39.9101653, lng: -75.0422303};
const at = (x: number, y: number) => toLatLng(origin, {x, y});
const SIX_TWELVE = (Math.atan(6 / 12) * 180) / Math.PI;

const gable = (centerAt = origin) => ({
  name: "buildings/test",
  center: {latitude: centerAt.lat, longitude: centerAt.lng},
  imageryDate: {year: 2024, month: 5, day: 3},
  imageryQuality: "HIGH",
  solarPotential: {
    buildingStats: {areaMeters2: 105, groundAreaMeters2: 92},
    roofSegmentStats: [
      {
        pitchDegrees: SIX_TWELVE,
        azimuthDegrees: 180,
        stats: {areaMeters2: 50, groundAreaMeters2: 44.72},
        center: {latitude: at(0, -2).lat, longitude: at(0, -2).lng},
        boundingBox: {sw: {latitude: at(-5.5, -4.2).lat, longitude: at(-5.5, -4.2).lng}, ne: {latitude: at(5.5, 0.2).lat, longitude: at(5.5, 0.2).lng}},
      },
      {
        pitchDegrees: SIX_TWELVE,
        azimuthDegrees: 0,
        stats: {areaMeters2: 50, groundAreaMeters2: 44.72},
        center: {latitude: at(0, 2).lat, longitude: at(0, 2).lng},
        boundingBox: {sw: {latitude: at(-5.5, -0.2).lat, longitude: at(-5.5, -0.2).lng}, ne: {latitude: at(5.5, 4.2).lat, longitude: at(5.5, 4.2).lng}},
      },
    ],
  },
});

function deps(overrides: Partial<AutoDraftDeps> = {}): AutoDraftDeps {
  return {
    geocode: vi.fn(async () => ({location: origin, formattedAddress: "132 Windsor Ave, Haddon Township, NJ 08108, USA"})),
    fetchSolar: vi.fn(async () => ({status: "success" as const, raw: gable()})),
    states: ["NJ"],
    ...overrides,
  };
}

describe("stateOf", () => {
  test("reads the state from a Google or submitted address", () => {
    expect(stateOf("132 Windsor Ave, Haddon Township, NJ 08108, USA")).toBe("NJ");
    expect(stateOf("5 Elm St, Worcester, MA 01602")).toBe("MA");
    expect(stateOf("5 Elm St")).toBeNull();
  });
});

describe("draftRoofFromAddress", () => {
  test("draws a Solar roof as a savable drawing", async () => {
    const outcome = await draftRoofFromAddress(deps(), "132 Windsor Ave, Haddon Township, NJ 08108");
    expect(outcome.status).toBe("drafted");
    if (outcome.status !== "drafted") return;
    expect(outcome.engine).toBe("solar");
    expect(savedDrawingSchema.safeParse(outcome.measurement.drawing).success).toBe(true);
    expect(outcome.measurement.drawing.planes).toHaveLength(2);
    expect(outcome.measurement.predominantPitchRise).toBe(6);
    expect(outcome.measurement.squares).toBeGreaterThan(9);
    expect(outcome.measurement.lengthsFt.ridge).toBeGreaterThan(30);
    expect(outcome.measurement.address).toBe("132 Windsor Ave, Haddon Township, NJ 08108, USA");
    expect(outcome.measurement.reviewFlags.join(" ")).not.toMatch(/address point|medium-quality|differ by/);
  });

  test("skips another state before spending a geocode", async () => {
    const d = deps();
    const outcome = await draftRoofFromAddress(d, "5 Elm St, Worcester, MA 01602");
    expect(outcome.status).toBe("out_of_area");
    expect(d.geocode).not.toHaveBeenCalled();
    expect(d.fetchSolar).not.toHaveBeenCalled();
  });

  test("skips an address that geocodes outside the served states", async () => {
    const d = deps({geocode: vi.fn(async () => ({location: origin, formattedAddress: "1 Main St, Philadelphia, PA 19103, USA"}))});
    expect((await draftRoofFromAddress(d, "1 Main St Philadelphia")).status).toBe("out_of_area");
    expect(d.fetchSolar).not.toHaveBeenCalled();
  });

  test("reports an address that doesn't geocode", async () => {
    expect((await draftRoofFromAddress(deps({geocode: vi.fn(async () => null)}), "nowhere road 1")).status).toBe("not_found");
  });

  test("tries medium quality once when high quality has no coverage", async () => {
    const fetchSolar = vi.fn()
      .mockResolvedValueOnce({status: "no_coverage"})
      .mockResolvedValueOnce({status: "success", raw: gable()});
    const outcome = await draftRoofFromAddress(deps({fetchSolar}), "132 Windsor Ave, Haddon Township, NJ 08108");
    expect(fetchSolar).toHaveBeenCalledTimes(2);
    expect(outcome.status === "drafted" && outcome.measurement.reviewFlags).toContain("Solar had only medium-quality imagery here.");
  });

  test("stops at the monthly cap", async () => {
    const outcome = await draftRoofFromAddress(deps({fetchSolar: vi.fn(async () => "over_budget" as const)}), "132 Windsor Ave, Haddon Township, NJ 08108");
    expect(outcome.status).toBe("over_budget");
  });

  test("flags a Solar building far from the address point", async () => {
    const far = toLatLng(origin, {x: 60, y: 0});
    const outcome = await draftRoofFromAddress(
      deps({fetchSolar: vi.fn(async () => ({status: "success" as const, raw: gable(far)}))}),
      "132 Windsor Ave, Haddon Township, NJ 08108",
    );
    expect(outcome.status === "drafted" && outcome.measurement.reviewFlags.join(" ")).toMatch(/60 m from the address point/);
  });

  test("leaves out a main pitch steeper than the table takes", async () => {
    const steep = gable();
    const seventyDegrees = 70; // about 33/12
    steep.solarPotential.roofSegmentStats.forEach((segment) => (segment.pitchDegrees = seventyDegrees));
    const outcome = await draftRoofFromAddress(
      deps({fetchSolar: vi.fn(async () => ({status: "success" as const, raw: steep}))}),
      "132 Windsor Ave, Haddon Township, NJ 08108",
    );
    expect(outcome.status).toBe("drafted");
    if (outcome.status !== "drafted") return;
    expect(outcome.measurement.predominantPitchRise).toBeNull();
    expect(outcome.measurement.reviewFlags.join(" ")).toMatch(/steeper than 30\/12/);
  });
});
