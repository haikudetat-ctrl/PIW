import {fireEvent, render, screen, waitFor, within} from "@testing-library/react";
import {afterEach, describe, expect, test, vi} from "vitest";
import {degreesFromPitchRise, toLatLng} from "@/domain/roof-drawing";
import {MEASUREMENT_HANDOFF_KEY} from "@/modules/roof-measure/measure-pricing";

vi.mock("./roof-plane-map-loader", () => ({
  RoofPlaneMap: ({planes, edges, dispatch}: {planes: Array<{id: string}>; edges: Array<{id: string; kind: string; planeIds: string[]}>; dispatch: (action: unknown) => void}) => (
    <div data-testid="map">
      {planes.length} planes, {edges.length} edges
      {planes.map((plane) => (
        <button key={plane.id} type="button" onClick={() => dispatch({type: "selectPlane", planeId: plane.id})}>select {plane.id}</button>
      ))}
      {edges.filter((edge) => edge.planeIds.length === 2).map((edge) => (
        <button key={edge.id} type="button" onClick={() => dispatch({type: "selectEdge", edgeId: edge.id})}>shared {edge.kind}</button>
      ))}
    </div>
  ),
}));

const {MeasureWorkbench} = await import("./measure-workbench");

const center = {lat: 40.35, lng: -74.07};
const at = (x: number, y: number) => toLatLng(center, {x, y});
const segment = (azimuth: number, y0: number, y1: number) => {
  const sw = at(-5, Math.min(y0, y1));
  const ne = at(5, Math.max(y0, y1));
  const mid = at(0, (y0 + y1) / 2);
  return {
    pitchDegrees: degreesFromPitchRise(6),
    azimuthDegrees: azimuth,
    stats: {areaMeters2: 44.72, groundAreaMeters2: 40},
    center: {latitude: mid.lat, longitude: mid.lng},
    boundingBox: {sw: {latitude: sw.lat, longitude: sw.lng}, ne: {latitude: ne.lat, longitude: ne.lng}},
    planeHeightAtCenterMeters: 36.2,
  };
};
const lookupResponse = {
  location: center,
  formattedAddress: "18 Harbor View Dr, Red Bank, NJ 07701, USA",
  solar: {
    status: "success" as const,
    cached: false,
    raw: {
      name: "buildings/test",
      center: {latitude: center.lat, longitude: center.lng},
      imageryDate: {year: 2024, month: 4, day: 2},
      imageryQuality: "HIGH",
      solarPotential: {
        buildingStats: {areaMeters2: 100},
        roofSegmentStats: [segment(0, 0, 4), segment(180, -4, 0)],
      },
    },
  },
  groundElevationMeters: 30,
  elevationNote: null,
};

afterEach(() => window.sessionStorage.clear());

describe("roof measuring sandbox", () => {
  test("loads Solar planes, prices the blended squares, and switches to the drawing once edited", async () => {
    const fetchLookup = vi.fn(async () => lookupResponse);
    render(<MeasureWorkbench fetchLookup={fetchLookup} />);
    fireEvent.change(screen.getByLabelText(/address, or latitude/i), {target: {value: "18 Harbor View Drive, Red Bank NJ"}});
    fireEvent.click(screen.getByRole("button", {name: "Look up roof"}));

    await waitFor(() => expect(screen.getByTestId("map")).toHaveTextContent("2 planes"));
    expect(fetchLookup).toHaveBeenCalledWith("18 Harbor View Drive, Red Bank NJ", "HIGH");
    expect(screen.getByRole("status")).toHaveTextContent("2 Solar segments");
    // Facet sum 9.6 squares, building 10.8, blended 10.2.
    expect(screen.getByText(/Price on 10\.2 squares \(Solar \(blended\)\)/)).toBeInTheDocument();
    expect(screen.getByLabelText("Stories")).toHaveDisplayValue(/Solar guess: Two stories/);

    fireEvent.click(screen.getByRole("button", {name: "select solar-1"}));
    fireEvent.change(screen.getByLabelText("Pitch rise per 12"), {target: {value: "9"}});
    expect(screen.getByText(/\(Drawing\)/)).toBeInTheDocument();
    expect(screen.getByText(/Would trigger/)).toBeInTheDocument();
  });

  test("types an exact side length and nudges the plane with arrow keys", async () => {
    render(<MeasureWorkbench fetchLookup={async () => lookupResponse} />);
    fireEvent.change(screen.getByLabelText(/address, or latitude/i), {target: {value: "40.35, -74.07"}});
    fireEvent.click(screen.getByRole("button", {name: "Look up roof"}));
    await screen.findByTestId("map");
    fireEvent.click(screen.getByRole("button", {name: "select solar-1"}));

    const firstSide = screen.getByLabelText(/^Length of side A–B in feet/);
    fireEvent.change(firstSide, {target: {value: "30"}});
    fireEvent.keyDown(firstSide, {key: "Enter"});
    expect(screen.getByLabelText(/^Length of side A–B in feet/)).toHaveValue(30);
    expect(screen.getByText(/\(Drawing\)/)).toBeInTheDocument();

    const before = (screen.getByLabelText(/^Length of side A–B in feet/) as HTMLInputElement).value;
    fireEvent.keyDown(window, {key: "ArrowRight", shiftKey: true});
    // Moving keeps lengths; Undo brings the move back.
    expect(screen.getByLabelText(/^Length of side A–B in feet/)).toHaveValue(Number(before));
    fireEvent.click(screen.getByRole("button", {name: "Undo"}));
    expect(screen.getByLabelText(/^Length of side A–B in feet/)).toHaveValue(30);
  });

  test("a typed measured report wins and the result can be handed to the assessment sandbox", async () => {
    render(<MeasureWorkbench sandboxLinks fetchLookup={async () => lookupResponse} />);
    fireEvent.change(screen.getByLabelText(/address, or latitude/i), {target: {value: "40.35, -74.07"}});
    fireEvent.click(screen.getByRole("button", {name: "Look up roof"}));
    await screen.findByTestId("map");

    const tier3 = screen.getByRole("heading", {name: /measured report \(tier 3\)/i}).parentElement!;
    fireEvent.change(within(tier3).getByLabelText("Total sq ft"), {target: {value: "1100"}});
    expect(screen.getByText(/Price on 11\.0 squares \(Measured report\)/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", {name: "Use in assessment sandbox"}));
    const saved = JSON.parse(window.sessionStorage.getItem(MEASUREMENT_HANDOFF_KEY)!);
    expect(saved).toMatchObject({squares: 11, tier: "measured", stories: "two"});
    expect(screen.getByRole("link", {name: /open the customer result/i})).toHaveAttribute("href", "/roof-estimate/dev-assessment?result=ready");
  });

  test("hides links to the dev-only sandbox in production", async () => {
    render(<MeasureWorkbench fetchLookup={async () => lookupResponse} />);
    fireEvent.change(screen.getByLabelText(/address, or latitude/i), {target: {value: "40.35, -74.07"}});
    fireEvent.click(screen.getByRole("button", {name: "Look up roof"}));
    await screen.findByTestId("map");
    expect(screen.queryByRole("button", {name: "Use in assessment sandbox"})).not.toBeInTheDocument();
    expect(screen.queryByRole("link", {name: /assessment sandbox/i})).not.toBeInTheDocument();
    expect(screen.getByRole("button", {name: "Copy report JSON"})).toBeInTheDocument();
  });

  test("without Solar coverage the aerial still loads for drawing by hand", async () => {
    render(<MeasureWorkbench fetchLookup={async () => ({...lookupResponse, solar: {status: "no_coverage" as const, cached: false}})} />);
    fireEvent.change(screen.getByLabelText(/address, or latitude/i), {target: {value: "somewhere"}});
    fireEvent.click(screen.getByRole("button", {name: "Look up roof"}));
    expect(await screen.findByTestId("map")).toHaveTextContent("0 planes");
    expect(screen.getByRole("status")).toHaveTextContent(/no coverage/i);
  });

  test("shows lookup errors", async () => {
    render(<MeasureWorkbench fetchLookup={async () => { throw new Error("ROOF_MEASURE_GOOGLE_API_KEY is not set"); }} />);
    fireEvent.change(screen.getByLabelText(/address, or latitude/i), {target: {value: "x st"}});
    fireEvent.click(screen.getByRole("button", {name: "Look up roof"}));
    expect(await screen.findByRole("alert")).toHaveTextContent("ROOF_MEASURE_GOOGLE_API_KEY");
  });
});

describe("roof measuring sandbox, phase 2", () => {
  async function loaded(props: Partial<Parameters<typeof MeasureWorkbench>[0]> = {}) {
    render(<MeasureWorkbench fetchLookup={async () => lookupResponse} {...props} />);
    fireEvent.change(screen.getByLabelText(/address, or latitude/i), {target: {value: "40.35, -74.07"}});
    fireEvent.click(screen.getByRole("button", {name: "Look up roof"}));
    await screen.findByTestId("map");
  }

  test("splits a shared ridge so each side is counted, then joins it back", async () => {
    await loaded();
    fireEvent.click(screen.getByRole("button", {name: "shared ridge"}));
    expect(screen.getByText(/Joined: one edge, counted once/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", {name: "Split"}));
    expect(screen.queryByRole("button", {name: "shared ridge"})).not.toBeInTheDocument();
  });

  test("merges two planes across their shared edge and starts a cut on the result", async () => {
    await loaded();
    fireEvent.click(screen.getByRole("button", {name: "shared ridge"}));
    fireEvent.click(screen.getByRole("button", {name: "Merge planes"}));
    expect(screen.getByTestId("map")).toHaveTextContent("1 planes");
    fireEvent.click(screen.getByRole("button", {name: "Cut in two"}));
    expect(screen.getByText(/Click where the cut starts/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", {name: "Cancel"}));
    expect(screen.getByRole("button", {name: "Draw a plane"})).toBeInTheDocument();
  });

  test("a plane marked as wall leaves the squares", async () => {
    await loaded();
    fireEvent.click(screen.getByRole("button", {name: "select solar-1"}));
    fireEvent.click(screen.getByLabelText(/Not roof \(wall face\)/));
    expect(screen.getByText(/Left out as wall/)).toBeInTheDocument();
    expect(screen.getByText(/1 faces/)).toBeInTheDocument();
  });

  test("saves the drawing with its job link and Solar response", async () => {
    const save = vi.fn(async () => ({ok: true as const, value: {id: "11111111-2222-4333-8444-555555555555"}}));
    const searchJobs = vi.fn(async () => ({ok: true as const, value: [{jnid: "jn1", label: "#4021 · 18 Harbor View Dr, Red Bank"}]}));
    const storage = {save, searchJobs, list: async () => ({ok: true as const, value: []})};
    await loaded({storage});
    fireEvent.change(screen.getByLabelText(/Link to a JobNimbus job/), {target: {value: "Harbor"}});
    fireEvent.click(await screen.findByRole("button", {name: /#4021/}));
    expect(screen.getByLabelText("Aerial imagery")).toHaveValue("nj2025");
    fireEvent.change(screen.getByLabelText("Aerial imagery"), {target: {value: "nj2020"}});
    fireEvent.click(screen.getByRole("button", {name: "Save drawing"}));
    expect(await screen.findByRole("status", {name: ""})).toBeInTheDocument();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const payload = (save.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(payload).toMatchObject({id: null, jobJnid: "jn1", stories: "two"});
    expect((payload.drawing as {planes: unknown[]}).planes).toHaveLength(2);
    expect(payload.drawing).toMatchObject({imagery: "nj2020"});
    expect(payload.solarResponse).toMatchObject({name: "buildings/test"});
    expect(await screen.findByRole("button", {name: "Save changes"})).toBeInTheDocument();
    expect(screen.getByRole("link", {name: "PDF report"})).toHaveAttribute("href", "/api/roof-measure/11111111-2222-4333-8444-555555555555/pdf");
  });

  test("shows why saving failed", async () => {
    const storage = {
      save: async () => ({ok: false as const, error: "Saving isn't switched on yet: the roof_measurements table hasn't been added to the database."}),
      searchJobs: async () => ({ok: true as const, value: []}),
      list: async () => ({ok: true as const, value: []}),
    };
    await loaded({storage});
    fireEvent.click(screen.getByRole("button", {name: "Save drawing"}));
    expect(await screen.findByRole("alert")).toHaveTextContent("roof_measurements table");
  });

  test("reopens a saved drawing without a new lookup", () => {
    const fetchLookup = vi.fn(async () => lookupResponse);
    const saved = {
      id: "11111111-2222-4333-8444-555555555555",
      address: "18 Harbor View Dr, Red Bank, NJ",
      latitude: center.lat,
      longitude: center.lng,
      squares: 9.6,
      jobJnid: "jn1",
      jobLabel: "#4021",
      updatedAt: "2026-11-27T16:00:00Z",
      solarResponse: lookupResponse.solar.raw as Record<string, unknown>,
      drawing: {version: 1 as const, planes: [], overrides: {}, pairModes: {}},
      measured: null,
      stories: "two" as const,
      wastePercent: 12,
    };
    render(<MeasureWorkbench fetchLookup={fetchLookup} initialSaved={saved} storage={{save: vi.fn(), searchJobs: vi.fn(), list: vi.fn()}} />);
    expect(screen.getByTestId("map")).toHaveTextContent("0 planes");
    expect(screen.getByText(/Linked to JobNimbus job #4021/)).toBeInTheDocument();
    expect(screen.getByRole("button", {name: "Save changes"})).toBeInTheDocument();
    expect(fetchLookup).not.toHaveBeenCalled();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });

  test("marks an unreviewed auto draft and lists what to check", () => {
    const saved = {
      id: "11111111-2222-4333-8444-555555555556",
      address: "132 Windsor Ave, Haddon Township, NJ 08108, USA",
      latitude: center.lat,
      longitude: center.lng,
      squares: 15.5,
      jobJnid: null,
      jobLabel: null,
      updatedAt: "2026-12-02T16:00:00Z",
      solarResponse: lookupResponse.solar.raw as Record<string, unknown>,
      drawing: {version: 1 as const, planes: [], overrides: {}, pairModes: {}},
      measured: null,
      stories: "unknown" as const,
      wastePercent: 10,
      origin: "auto" as const,
      reviewed: false,
      reviewFlags: ["Solar's building is 40 m from the address point; make sure it's the right house."],
    };
    render(<MeasureWorkbench fetchLookup={vi.fn()} initialSaved={saved} storage={{save: vi.fn(), searchJobs: vi.fn(), list: vi.fn()}} />);
    expect(screen.getByRole("note")).toHaveTextContent(/Auto draft, not reviewed/);
    expect(screen.getByRole("note")).toHaveTextContent(/40 m from the address point/);
    expect(screen.getByRole("button", {name: "Auto drafts to review"})).toBeInTheDocument();
  });
});
