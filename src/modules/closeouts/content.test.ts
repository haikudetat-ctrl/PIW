import { describe, expect, it, vi } from "vitest";
import {
  CHANNEL_MAX_LENGTH,
  buildContentBrief,
  checkDraft,
  contentPrompt,
  findPrivateTerm,
  generateContentDrafts,
  installDayCount,
  jobCloseoutContentEnabled,
  readModelConfig,
  templateDrafts,
  type BriefInput,
} from "./content";

function input(overrides: Partial<BriefInput["closeout"]> = {}, job: Partial<BriefInput["job"]> = {}): BriefInput {
  return {
    companyName: "Shoreline Roofing",
    job: {
      city: "Linwood",
      state: "NJ",
      jobType: "Roof",
      shingleLine: "Landmark",
      addressLine1: "14 Maple Avenue",
      customerName: "Dana Whitfield",
      salesRepName: "Pete Thomas",
      ...job,
    },
    closeout: {
      squaresInstalled: 24.5,
      installStartedOn: "2026-12-01",
      installCompletedOn: "2026-12-02",
      layersRemoved: 2,
      deckingSheetsReplaced: 6,
      featureNote: "Found two layers of shingles over soft decking along the back eave.",
      homeownerName: "Dana Whitfield",
      selectedPhotoCount: 8,
      ...overrides,
    },
    roofrPitch12: 6,
    settings: { voice: null, callToAction: "Get My Free Roof Estimate", link: "https://example.com/estimate" },
  };
}

function modelReply(drafts: unknown) {
  return new Response(
    JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(drafts) }] }),
    { status: 200 },
  );
}

describe("jobCloseoutContentEnabled", () => {
  it("needs both the closeout switch and the content switch", () => {
    expect(jobCloseoutContentEnabled({})).toBe(false);
    expect(jobCloseoutContentEnabled({ CLOSEOUT_CONTENT_ENABLED: "true" })).toBe(false);
    expect(jobCloseoutContentEnabled({ JOB_CLOSEOUTS_ENABLED: "true" })).toBe(false);
    expect(jobCloseoutContentEnabled({ JOB_CLOSEOUTS_ENABLED: "true", CLOSEOUT_CONTENT_ENABLED: "true" })).toBe(true);
  });
});

describe("buildContentBrief", () => {
  it("carries the town and the work, and nothing that identifies the homeowner", () => {
    const built = buildContentBrief(input());
    expect(built).not.toBeNull();
    const serialized = JSON.stringify(built?.brief);
    expect(serialized).toContain("Linwood");
    expect(serialized).not.toContain("Maple");
    expect(serialized).not.toContain("Whitfield");
    expect(serialized).not.toContain("Pete");
    expect(built?.privateTerms).toEqual(expect.arrayContaining(["dana", "whitfield", "pete", "thomas", "14 maple avenue"]));
  });

  it("drops the manager's line when it names the homeowner", () => {
    const built = buildContentBrief(input({ featureNote: "The Whitfield house had three skylights to flash." }));
    expect(built?.brief.featureNote).toBeNull();
  });

  it("returns nothing without a town", () => {
    expect(buildContentBrief(input({}, { city: " " }))).toBeNull();
  });
});

describe("findPrivateTerm", () => {
  it("matches whole words only", () => {
    expect(findPrivateTerm("A new roof in Parkside.", ["park"])).toBeNull();
    expect(findPrivateTerm("A new roof for Mr. Park.", ["park"])).toBe("park");
  });
});

describe("installDayCount", () => {
  it("counts both the first and the last day", () => {
    expect(installDayCount("2026-12-01", "2026-12-02")).toBe(2);
    expect(installDayCount("2026-12-01", "2026-12-01")).toBe(1);
    expect(installDayCount("2026-12-02", "2026-12-01")).toBeNull();
    expect(installDayCount(null, "2026-12-01")).toBeNull();
  });
});

describe("templateDrafts", () => {
  it("writes one draft per channel from the facts, inside each channel's limit", () => {
    const built = buildContentBrief(input());
    if (!built) throw new Error("expected a brief");
    const drafts = templateDrafts(built.brief);
    expect(drafts.map((draft) => draft.channel)).toEqual(["project_post", "facebook", "google_business"]);
    for (const draft of drafts) {
      expect(draft.source).toBe("template");
      expect(draft.body.length).toBeLessThanOrEqual(CHANNEL_MAX_LENGTH[draft.channel]);
      expect(checkDraft(draft, built.privateTerms)).toEqual({ ok: true });
      expect(draft.body).toContain("Get My Free Roof Estimate: https://example.com/estimate");
    }
    const post = drafts[0];
    expect(post?.title).toBe("Landmark roof replacement in Linwood, NJ");
    expect(post?.body).toContain("finished in December 2026");
    expect(post?.body).toContain("24.5 squares (2,450 square feet) at a 6/12 pitch");
    expect(post?.body).toContain("2 days");
    expect(post?.body).toContain("6 sheets of roof decking");
    expect(post?.body).toContain("Found two layers of shingles");
  });

  it("leaves out facts the closeout does not have", () => {
    const built = buildContentBrief(
      input({ squaresInstalled: null, layersRemoved: null, deckingSheetsReplaced: 0, featureNote: null, installStartedOn: null }, { shingleLine: null }),
    );
    if (!built) throw new Error("expected a brief");
    const post = templateDrafts(built.brief)[0];
    expect(post?.title).toBe("Roof replacement in Linwood, NJ");
    expect(post?.body).not.toMatch(/squares|decking|layer|null|undefined/);
  });
});

describe("checkDraft", () => {
  it("rejects private details, prices, em dashes and overlong drafts", () => {
    const terms = ["whitfield", "14 maple avenue"];
    expect(checkDraft({ channel: "facebook", title: null, body: "New roof for the Whitfield family." }, terms)).toEqual({
      ok: false,
      reason: "private detail",
    });
    expect(checkDraft({ channel: "facebook", title: null, body: "New roof at 14 Maple Avenue." }, terms).ok).toBe(false);
    expect(checkDraft({ channel: "facebook", title: null, body: "A $14,000 roof in Linwood." }, terms)).toEqual({ ok: false, reason: "price" });
    expect(checkDraft({ channel: "facebook", title: null, body: "A roof — done." }, terms)).toEqual({ ok: false, reason: "em dash" });
    expect(checkDraft({ channel: "facebook", title: null, body: "x".repeat(701) }, terms)).toEqual({ ok: false, reason: "too long" });
  });
});

describe("contentPrompt", () => {
  it("sends the facts and the rules, never the private details", () => {
    const built = buildContentBrief(input());
    if (!built) throw new Error("expected a brief");
    const prompt = contentPrompt(built.brief);
    const all = `${prompt.system}\n${prompt.user}`;
    expect(all).toContain("Linwood");
    expect(all).toContain("Use only the facts given");
    expect(all).not.toContain("Maple");
    expect(all).not.toContain("Whitfield");
    expect(all).not.toContain("Pete");
  });
});

describe("readModelConfig", () => {
  it("is off without a key and defaults the model", () => {
    expect(readModelConfig({})).toBeNull();
    expect(readModelConfig({ ANTHROPIC_API_KEY: "key" })).toEqual({ apiKey: "key", model: "claude-haiku-5-5" });
    expect(readModelConfig({ ANTHROPIC_API_KEY: "key", CLOSEOUT_CONTENT_MODEL: "other" })?.model).toBe("other");
  });
});

describe("generateContentDrafts", () => {
  const built = buildContentBrief(input());
  if (!built) throw new Error("expected a brief");
  const model = { apiKey: "key", model: "claude-haiku-5-5" };

  it("uses the built-in wording when no model is configured", async () => {
    const fetchFn = vi.fn();
    const result = await generateContentDrafts(built.brief, built.privateTerms, { model: null, fetchFn });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(result.drafts.every((draft) => draft.source === "template")).toBe(true);
    expect(result.notes).toEqual([]);
  });

  it("keeps a model's drafts that pass the checks", async () => {
    const fetchFn = vi.fn(async () =>
      modelReply({
        project_post: { title: "A two-layer tear-off in Linwood", body: "We replaced a roof in Linwood this month." },
        facebook: { body: "A Linwood roof, finished in two days." },
        google_business: { body: "Roof replacement completed in Linwood, NJ." },
      }),
    );
    const result = await generateContentDrafts(built.brief, built.privateTerms, { model, fetchFn });
    expect(result.drafts.map((draft) => draft.source)).toEqual(["model", "model", "model"]);
    expect(result.drafts[0]?.title).toBe("A two-layer tear-off in Linwood");
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(String(init.body)).not.toContain("Whitfield");
    expect(String(init.body)).not.toContain("Maple");
    const sent = JSON.parse(String(init.body)) as {
      tools?: unknown;
      tool_choice?: unknown;
      output_config: { format: { type: string; schema: { required: string[]; additionalProperties: boolean } } };
    };
    // Forced tool calls are refused by the current Sonnet and Opus models.
    expect(sent.tools).toBeUndefined();
    expect(sent.tool_choice).toBeUndefined();
    expect(sent.output_config.format.type).toBe("json_schema");
    expect(sent.output_config.format.schema.required).toEqual(["project_post", "facebook", "google_business"]);
    expect(sent.output_config.format.schema.additionalProperties).toBe(false);
  });

  it("keeps drafts that contain quotation marks and line breaks", async () => {
    const body = 'The homeowner asked for a "like new" roof.\n\nWe replaced it in two days.';
    const fetchFn = vi.fn(async () =>
      modelReply({
        project_post: { title: 'A "like new" roof in Linwood', body },
        facebook: { body: 'A "like new" roof in Linwood.' },
        google_business: { body: "Roof replacement completed in Linwood, NJ." },
      }),
    );
    const result = await generateContentDrafts(built.brief, built.privateTerms, { model, fetchFn });
    expect(result.notes).toEqual([]);
    expect(result.drafts[0]?.body).toBe(body);
  });

  it("reports the API's own reason when a request is rejected", async () => {
    const rejected = await generateContentDrafts(built.brief, built.privateTerms, {
      model,
      fetchFn: vi.fn(
        async () =>
          new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "tool_choice is not supported" } }), {
            status: 400,
          }),
      ),
    });
    expect(rejected.drafts.every((draft) => draft.source === "template")).toBe(true);
    expect(rejected.notes[0]).toContain("400: tool_choice is not supported");
  });

  it("falls back when the reply was cut off", async () => {
    const cut = await generateContentDrafts(built.brief, built.privateTerms, {
      model,
      fetchFn: vi.fn(async () => new Response(JSON.stringify({ stop_reason: "max_tokens", content: [] }), { status: 200 })),
    });
    expect(cut.drafts.every((draft) => draft.source === "template")).toBe(true);
    expect(cut.notes[0]).toContain("ran out of room");
  });

  it("replaces only the draft that names the homeowner", async () => {
    const fetchFn = vi.fn(async () =>
      modelReply({
        project_post: { title: "Linwood roof", body: "We replaced a roof in Linwood." },
        facebook: { body: "Thanks to the Whitfield family for trusting us." },
        google_business: { body: "Roof replacement completed in Linwood, NJ." },
      }),
    );
    const result = await generateContentDrafts(built.brief, built.privateTerms, { model, fetchFn });
    expect(result.drafts.map((draft) => draft.source)).toEqual(["model", "template", "model"]);
    expect(result.notes).toEqual(["Facebook post: model draft rejected (private detail); used the built-in wording."]);
  });

  it("falls back for every channel when the request fails or the reply is not the expected JSON", async () => {
    const failed = await generateContentDrafts(built.brief, built.privateTerms, {
      model,
      fetchFn: vi.fn(async () => new Response("no", { status: 529 })),
    });
    expect(failed.drafts.every((draft) => draft.source === "template")).toBe(true);
    expect(failed.notes[0]).toContain("529");

    const garbled = await generateContentDrafts(built.brief, built.privateTerms, {
      model,
      fetchFn: vi.fn(async () => new Response(JSON.stringify({ content: [{ type: "text", text: "Sure, here you go." }] }), { status: 200 })),
    });
    expect(garbled.drafts.every((draft) => draft.source === "template")).toBe(true);
  });
});
