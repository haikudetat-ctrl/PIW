import { describe, expect, it, vi } from "vitest";
import {
  CHANNEL_MAX_LENGTH,
  NO_STORY_NOTE,
  buildContentBrief,
  checkDraft,
  clampAtWord,
  contentPrompt,
  detailFacts,
  findPrivateTerm,
  generateContentDrafts,
  hasStory,
  installDayCount,
  jobCloseoutContentEnabled,
  readModelConfig,
  slugify,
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
      featureNote: "Deck was solid except along the back eave.",
      replacementReason: "A leak over the kitchen after a storm. The roof was 22 years old.",
      crewFindings: "Rotted decking along the back eave from failed flashing. Replaced the wood and reflashed it.",
      homeownerName: "Dana Whitfield",
      selectedPhotoCount: 8,
      ...overrides,
    },
    roofrPitch12: 9,
    settings: {
      voice: null,
      callToAction: "Get My Free Roof Estimate",
      link: "https://example.com/estimate",
      companyFacts: "- In business for more than 15 years\nFinancing is available\n\n",
    },
  };
}

const NO_STORY = { featureNote: null, replacementReason: null, crewFindings: null, layersRemoved: 1, deckingSheetsReplaced: 0 };

function brief(overrides: Partial<BriefInput["closeout"]> = {}, job: Partial<BriefInput["job"]> = {}) {
  const built = buildContentBrief(input(overrides, job));
  if (!built) throw new Error("expected a brief");
  return built;
}

function modelReply(drafts: unknown) {
  return new Response(
    JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(drafts) }] }),
    { status: 200 },
  );
}

const goodReply = {
  project_post: {
    title: "Roof Replacement in Linwood, NJ After a Kitchen Leak",
    meta_description:
      "A roof replacement in Linwood, NJ that started with a kitchen leak: rotted decking found and replaced, new flashing, and a new roof in two days.",
    image_alt_text: "New shingle roof on a two-story home in Linwood, NJ",
    body: "This roof replacement in Linwood, NJ started with a leak over the kitchen.\n\n## What did we find?\n\nRotted wood along the back eave.",
  },
  facebook: { body: "A leak over the kitchen turned into a new roof in Linwood." },
  google_business: { body: "Roof replacement in Linwood, NJ after a storm leak." },
};

describe("jobCloseoutContentEnabled", () => {
  it("needs both the closeout switch and the content switch", () => {
    expect(jobCloseoutContentEnabled({})).toBe(false);
    expect(jobCloseoutContentEnabled({ CLOSEOUT_CONTENT_ENABLED: "true" })).toBe(false);
    expect(jobCloseoutContentEnabled({ JOB_CLOSEOUTS_ENABLED: "true" })).toBe(false);
    expect(jobCloseoutContentEnabled({ JOB_CLOSEOUTS_ENABLED: "true", CLOSEOUT_CONTENT_ENABLED: "true" })).toBe(true);
  });
});

describe("buildContentBrief", () => {
  it("carries the town, the story and the company facts, and nothing that identifies the homeowner", () => {
    const built = brief();
    const serialized = JSON.stringify(built.brief);
    expect(serialized).toContain("Linwood");
    expect(serialized).toContain("leak over the kitchen");
    expect(serialized).not.toContain("Maple");
    expect(serialized).not.toContain("Whitfield");
    expect(serialized).not.toContain("Pete");
    expect(built.brief.companyFacts).toEqual(["In business for more than 15 years", "Financing is available"]);
    expect(built.privateTerms).toEqual(expect.arrayContaining(["dana", "whitfield", "pete", "thomas", "14 maple avenue"]));
  });

  it("drops any of the manager's answers that names the homeowner or the street", () => {
    const built = brief({
      featureNote: "The Whitfield house had three skylights to flash.",
      replacementReason: "Dana wanted it done before selling.",
      crewFindings: "Soft wood on the side facing the 14 Maple Avenue driveway.",
    });
    expect(built.brief.featureNote).toBeNull();
    expect(built.brief.replacementReason).toBeNull();
    expect(built.brief.crewFindings).toBeNull();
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

describe("small helpers", () => {
  it("counts both the first and the last install day", () => {
    expect(installDayCount("2026-12-01", "2026-12-02")).toBe(2);
    expect(installDayCount("2026-12-01", "2026-12-01")).toBe(1);
    expect(installDayCount("2026-12-02", "2026-12-01")).toBeNull();
    expect(installDayCount(null, "2026-12-01")).toBeNull();
  });

  it("builds page addresses and trims text at a word", () => {
    expect(slugify("Roof Replacement in Linwood, NJ: December 2026!")).toBe("roof-replacement-in-linwood-nj-december-2026");
    expect(slugify("word ".repeat(30)).length).toBeLessThanOrEqual(80);
    expect(slugify("word ".repeat(30))).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(clampAtWord("one two three four", 9)).toBe("one two");
    expect(clampAtWord("short", 9)).toBe("short");
  });
});

describe("story and details", () => {
  it("puts measurements in a homeowner's words", () => {
    const details = detailFacts(brief().brief).join(" ");
    expect(details).toContain("about 2,500 square feet");
    expect(details).toContain("The roof is steep.");
    expect(details).not.toMatch(/squares|\/12/);
  });

  it("knows when a job has nothing to say", () => {
    expect(hasStory(brief().brief)).toBe(true);
    expect(hasStory(brief(NO_STORY).brief)).toBe(false);
  });
});

describe("templateDrafts", () => {
  it("writes a story-first website post with search fields, plus two short posts", () => {
    const built = brief();
    const drafts = templateDrafts(built.brief);
    expect(drafts.map((draft) => draft.channel)).toEqual(["project_post", "facebook", "google_business"]);
    for (const draft of drafts) {
      expect(draft.source).toBe("template");
      expect(draft.body.length).toBeLessThanOrEqual(CHANNEL_MAX_LENGTH[draft.channel]);
      expect(checkDraft(draft, built.privateTerms)).toEqual({ ok: true });
      expect(draft.body).toContain("Get My Free Roof Estimate: https://example.com/estimate");
    }
    const post = drafts[0];
    expect(post?.title).toBe("Landmark Roof Replacement in Linwood, NJ");
    expect(post?.body.startsWith("We finished a roof replacement in Linwood, NJ in December 2026.")).toBe(true);
    expect(post?.body).toContain("## Why the roof was replaced");
    expect(post?.body).toContain("## What we found and what we did");
    expect(post?.body).toContain("6 sheets of decking");
    expect(post?.slug).toBe("roof-replacement-linwood-nj-december-2026");
    expect(post?.metaDescription?.length).toBeLessThanOrEqual(155);
    expect(post?.imageAltText).toBe("New Landmark roof on a home in Linwood, NJ");
    expect(drafts[1]?.metaDescription).toBeNull();
  });

  it("writes no website post for a job with no story", () => {
    const drafts = templateDrafts(brief(NO_STORY).brief);
    expect(drafts.map((draft) => draft.channel)).toEqual(["facebook", "google_business"]);
    expect(drafts.map((draft) => draft.body).join("\n")).not.toMatch(/undefined|null/);
  });
});

describe("checkDraft", () => {
  const terms = ["whitfield", "14 maple avenue"];
  const facebook = (body: string) => checkDraft({ channel: "facebook", title: null, body }, terms);

  it("rejects private details, prices, em dashes and overlong drafts", () => {
    expect(facebook("New roof for the Whitfield family.")).toEqual({ ok: false, reason: "private detail" });
    expect(facebook("New roof at 14 Maple Avenue.").ok).toBe(false);
    expect(facebook("A $14,000 roof in Linwood.")).toEqual({ ok: false, reason: "price" });
    expect(facebook("A roof — done.")).toEqual({ ok: false, reason: "em dash" });
    expect(facebook("x".repeat(701))).toEqual({ ok: false, reason: "too long" });
  });

  it("rejects roofing jargon and long titles, and reads the search fields too", () => {
    expect(facebook("A 24.5 squares roof.")).toEqual({ ok: false, reason: "roofing jargon" });
    expect(facebook("One day on a 22.9-square roof.")).toEqual({ ok: false, reason: "roofing jargon" });
    expect(facebook("The roof has an 8/12 pitch.")).toEqual({ ok: false, reason: "roofing jargon" });
    expect(facebook("About 2,400 square feet of roof.")).toEqual({ ok: true });
    expect(checkDraft({ channel: "project_post", title: "t".repeat(71), body: "ok" }, terms)).toEqual({ ok: false, reason: "title too long" });
    expect(
      checkDraft({ channel: "project_post", title: "ok", body: "ok", metaDescription: "For the Whitfield family." }, terms),
    ).toEqual({ ok: false, reason: "private detail" });
  });
});

describe("contentPrompt", () => {
  it("leads with the story, gives the search phrase and company facts, and keeps private details out", () => {
    const prompt = contentPrompt(brief().brief);
    const all = `${prompt.system}\n${prompt.user}`;
    expect(prompt.system).toContain('people search for "roof replacement in Linwood, NJ"');
    expect(prompt.system).toContain('Never write the word "squares"');
    expect(prompt.user.indexOf("Story:")).toBeLessThan(prompt.user.indexOf("Details:"));
    expect(prompt.user).toContain("Why the roof was replaced: A leak over the kitchen");
    expect(prompt.user).toContain("Company facts:\n- In business for more than 15 years");
    expect(all).not.toContain("Maple");
    expect(all).not.toContain("Whitfield");
    expect(all).not.toContain("Pete");
    expect(all).not.toMatch(/24\.5|9\/12/);
  });

  it("asks for no website post when there is no story", () => {
    const prompt = contentPrompt(brief(NO_STORY).brief);
    expect(prompt.user).toContain("Story: none was recorded");
    expect(prompt.user).toContain("There is not enough here for a website post.");
    expect(prompt.system).not.toContain("Website post title");
  });
});

describe("readModelConfig", () => {
  it("is off without a key and defaults the model", () => {
    expect(readModelConfig({})).toBeNull();
    expect(readModelConfig({ ANTHROPIC_API_KEY: "key" })).toEqual({ apiKey: "key", model: "claude-haiku-5-5" });
    expect(readModelConfig({ ANTHROPIC_API_KEY: "key", CLOSEOUT_CONTENT_MODEL: "other" })?.model).toBe("other");
  });

  it("reads an effort level only when it is a known one", () => {
    expect(readModelConfig({ ANTHROPIC_API_KEY: "key", CLOSEOUT_CONTENT_EFFORT: " Medium " })?.effort).toBe("medium");
    expect(readModelConfig({ ANTHROPIC_API_KEY: "key", CLOSEOUT_CONTENT_EFFORT: "max" })?.effort).toBeUndefined();
    expect(readModelConfig({ ANTHROPIC_API_KEY: "key" })).not.toHaveProperty("effort");
  });
});

describe("generateContentDrafts", () => {
  const built = brief();
  const model = { apiKey: "key", model: "claude-sonnet-5-5" };

  it("uses the built-in wording when no model is configured", async () => {
    const fetchFn = vi.fn();
    const result = await generateContentDrafts(built.brief, built.privateTerms, { model: null, fetchFn });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(result.drafts.every((draft) => draft.source === "template")).toBe(true);
    expect(result.notes).toEqual([]);
  });

  it("keeps a model's drafts that pass the checks and builds the page address itself", async () => {
    const fetchFn = vi.fn(async () => modelReply(goodReply));
    const result = await generateContentDrafts(built.brief, built.privateTerms, { model, fetchFn });
    expect(result.notes).toEqual([]);
    expect(result.drafts.map((draft) => [draft.channel, draft.source])).toEqual([
      ["project_post", "model"],
      ["facebook", "model"],
      ["google_business", "model"],
    ]);
    const post = result.drafts[0];
    expect(post?.title).toBe(goodReply.project_post.title);
    expect(post?.slug).toBe("roof-replacement-linwood-nj-december-2026");
    expect(post?.metaDescription).toBe(goodReply.project_post.meta_description);
    expect(post?.imageAltText).toBe(goodReply.project_post.image_alt_text);

    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(String(init.body)).not.toContain("Whitfield");
    expect(String(init.body)).not.toContain("Maple");
    const sent = JSON.parse(String(init.body)) as {
      max_tokens: number;
      thinking?: unknown;
      tools?: unknown;
      tool_choice?: unknown;
      output_config: { effort?: string; format: { type: string; schema: { required: string[]; additionalProperties: boolean } } };
    };
    // The model thinks before it writes and that counts toward the limit.
    expect(sent.max_tokens).toBeGreaterThanOrEqual(8000);
    expect(sent.thinking).toBeUndefined();
    expect(sent.output_config.effort).toBeUndefined();
    // Forced tool calls are refused by the current Sonnet and Opus models.
    expect(sent.tools).toBeUndefined();
    expect(sent.tool_choice).toBeUndefined();
    expect(sent.output_config.format.type).toBe("json_schema");
    expect(sent.output_config.format.schema.required).toEqual(["project_post", "facebook", "google_business"]);
    expect(sent.output_config.format.schema.additionalProperties).toBe(false);
  });

  it("sends the effort level when one is configured", async () => {
    const fetchFn = vi.fn(async () => modelReply(goodReply));
    await generateContentDrafts(built.brief, built.privateTerms, { model: { ...model, effort: "low" }, fetchFn });
    const [, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    const sent = JSON.parse(String(init.body)) as { output_config: { effort?: string; format: { type: string } } };
    expect(sent.output_config.effort).toBe("low");
    expect(sent.output_config.format.type).toBe("json_schema");
  });

  it("trims a long search description instead of rejecting the post", async () => {
    const long = "A roof replacement in Linwood that began with a leak. ".repeat(5);
    const fetchFn = vi.fn(async () => modelReply({ ...goodReply, project_post: { ...goodReply.project_post, meta_description: long } }));
    const result = await generateContentDrafts(built.brief, built.privateTerms, { model, fetchFn });
    expect(result.drafts[0]?.source).toBe("model");
    expect(result.drafts[0]?.metaDescription?.length).toBeLessThanOrEqual(160);
  });

  it("replaces only the draft that breaks a rule", async () => {
    const fetchFn = vi.fn(async () =>
      modelReply({ ...goodReply, facebook: { body: "Thanks to the Whitfield family for trusting us." } }),
    );
    const result = await generateContentDrafts(built.brief, built.privateTerms, { model, fetchFn });
    expect(result.drafts.map((draft) => draft.source)).toEqual(["model", "template", "model"]);
    expect(result.notes).toEqual(["Facebook post: model draft rejected (private detail); used the built-in wording."]);
  });

  it("asks for and keeps only the two short posts when the job has no story", async () => {
    const thin = brief(NO_STORY);
    const fetchFn = vi.fn(async () => modelReply({ facebook: goodReply.facebook, google_business: goodReply.google_business }));
    const result = await generateContentDrafts(thin.brief, thin.privateTerms, { model, fetchFn });
    expect(result.drafts.map((draft) => draft.channel)).toEqual(["facebook", "google_business"]);
    expect(result.notes).toEqual([NO_STORY_NOTE]);
    const [, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    const sent = JSON.parse(String(init.body)) as { output_config: { format: { schema: { required: string[] } } } };
    expect(sent.output_config.format.schema.required).toEqual(["facebook", "google_business"]);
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

  it("falls back when the reply was cut off or is not the expected JSON", async () => {
    const cut = await generateContentDrafts(built.brief, built.privateTerms, {
      model,
      fetchFn: vi.fn(async () => new Response(JSON.stringify({ stop_reason: "max_tokens", content: [] }), { status: 200 })),
    });
    expect(cut.drafts.every((draft) => draft.source === "template")).toBe(true);
    expect(cut.notes[0]).toContain("ran out of room");

    const garbled = await generateContentDrafts(built.brief, built.privateTerms, {
      model,
      fetchFn: vi.fn(async () => new Response(JSON.stringify({ content: [{ type: "text", text: "Sure, here you go." }] }), { status: 200 })),
    });
    expect(garbled.drafts.every((draft) => draft.source === "template")).toBe(true);
  });
});
