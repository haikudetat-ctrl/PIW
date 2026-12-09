import { z } from "zod";

// Marketing drafts from a closed-out job: a project post for the website, a
// Facebook post and a Google Business Profile post. Everything here is pure
// so the wording rules can be tested without a database or a network.
//
// What may appear in a draft: the town, the roof, the work done, the story
// the production manager wrote for this purpose (why the roof was replaced,
// what the crew found, one line about the job) and the company's own
// approved facts. What may not: the homeowner's name, the street address,
// the sales rep, prices, or the internal production notes. The brief never carries those, and every draft
// is checked against them before it is kept.

type Environment = Record<string, string | undefined>;

export const CONTENT_CHANNELS = ["project_post", "facebook", "google_business"] as const;
export type ContentChannel = (typeof CONTENT_CHANNELS)[number];

export const CHANNEL_LABEL: Record<ContentChannel, string> = {
  project_post: "Website project post",
  facebook: "Facebook post",
  google_business: "Google Business Profile post",
};

// Google Business Profile posts are cut off at 1,500 characters. The other
// limits keep each piece the length people read on that channel.
export const CHANNEL_MAX_LENGTH: Record<ContentChannel, number> = {
  project_post: 4000,
  facebook: 700,
  google_business: 1500,
};

export const DEFAULT_CONTENT_MODEL = "claude-haiku-5-5";
const DEFAULT_CALL_TO_ACTION = "Get a free roof estimate";
const DEFAULT_VOICE =
  "A knowledgeable local roofing contractor talking to a homeowner. Calm, plain English, specific. No hype, no pressure and no fear.";

export function jobCloseoutContentEnabled(environment: Environment = process.env): boolean {
  return environment.JOB_CLOSEOUTS_ENABLED === "true" && environment.CLOSEOUT_CONTENT_ENABLED === "true";
}

export type ContentBrief = {
  companyName: string;
  town: string;
  state: string | null;
  jobType: string | null;
  shingleLine: string | null;
  squares: number | null;
  pitch12: number | null;
  installStartedOn: string | null;
  installCompletedOn: string | null;
  layersRemoved: number | null;
  deckingSheetsReplaced: number | null;
  featureNote: string | null;
  replacementReason: string | null;
  crewFindings: string | null;
  companyFacts: string[];
  photoCount: number;
  voice: string;
  callToAction: string;
  link: string | null;
};

export type ContentDraft = {
  channel: ContentChannel;
  title: string | null;
  body: string;
  // Search fields, website post only.
  metaDescription: string | null;
  slug: string | null;
  imageAltText: string | null;
  source: "template" | "model";
  model: string | null;
};

export type BriefInput = {
  companyName: string | null;
  job: {
    city: string | null;
    state: string | null;
    jobType: string | null;
    shingleLine: string | null;
    addressLine1: string | null;
    customerName: string | null;
    salesRepName: string | null;
  };
  closeout: {
    squaresInstalled: number | null;
    installStartedOn: string | null;
    installCompletedOn: string | null;
    layersRemoved: number | null;
    deckingSheetsReplaced: number | null;
    featureNote: string | null;
    replacementReason: string | null;
    crewFindings: string | null;
    homeownerName: string | null;
    selectedPhotoCount: number;
  };
  roofrPitch12: number | null;
  settings: { voice: string | null; callToAction: string | null; link: string | null; companyFacts: string | null } | null;
};

const clean = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

// Words that must never appear in a draft: the homeowner's and rep's names
// and the street address. Short name parts ("Li", "Jo") are skipped because
// they match ordinary words.
export function privateTerms(input: BriefInput): string[] {
  const terms = new Set<string>();
  for (const name of [input.job.customerName, input.closeout.homeownerName, input.job.salesRepName]) {
    for (const part of (name ?? "").split(/[\s,&/]+/)) {
      const word = part.replace(/[^\p{L}'-]/gu, "");
      if (word.length >= 4) terms.add(word.toLowerCase());
    }
  }
  const street = clean(input.job.addressLine1);
  if (street) terms.add(street.toLowerCase());
  return [...terms];
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function findPrivateTerm(text: string, terms: readonly string[]): string | null {
  const haystack = text.toLowerCase();
  for (const term of terms) {
    if (new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(term)}($|[^\\p{L}\\p{N}])`, "u").test(haystack)) return term;
  }
  return null;
}

// Returns null when there is no town to anchor the post to: a project post
// with no place says nothing a reader can use.
export function buildContentBrief(input: BriefInput): { brief: ContentBrief; privateTerms: string[] } | null {
  const town = clean(input.job.city);
  if (!town) return null;
  const terms = privateTerms(input);
  // The manager's own words are used as written, so any of them that names
  // the homeowner or the street is dropped.
  const safe = (value: string | null) => {
    const text = clean(value);
    return text && !findPrivateTerm(text, terms) ? text : null;
  };
  const featureNote = safe(input.closeout.featureNote);
  return {
    privateTerms: terms,
    brief: {
      companyName: clean(input.companyName) ?? "Our crew",
      town,
      state: clean(input.job.state),
      jobType: clean(input.job.jobType),
      shingleLine: clean(input.job.shingleLine),
      squares: input.closeout.squaresInstalled,
      pitch12: input.roofrPitch12,
      installStartedOn: input.closeout.installStartedOn,
      installCompletedOn: input.closeout.installCompletedOn,
      layersRemoved: input.closeout.layersRemoved,
      deckingSheetsReplaced: input.closeout.deckingSheetsReplaced,
      featureNote,
      replacementReason: safe(input.closeout.replacementReason),
      crewFindings: safe(input.closeout.crewFindings),
      companyFacts: (input.settings?.companyFacts ?? "")
        .split(/\r?\n/)
        .map((line) => line.replace(/^[-*\s]+/, "").trim())
        .filter(Boolean)
        .slice(0, 20),
      photoCount: input.closeout.selectedPhotoCount,
      voice: clean(input.settings?.voice) ?? DEFAULT_VOICE,
      callToAction: clean(input.settings?.callToAction) ?? DEFAULT_CALL_TO_ACTION,
      link: clean(input.settings?.link),
    },
  };
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function monthAndYear(isoDate: string | null): string | null {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(isoDate ?? "");
  if (!match) return null;
  const month = MONTHS.at(Number(match[2]) - 1);
  return month ? `${month} ${match[1]}` : null;
}

export function installDayCount(startedOn: string | null, completedOn: string | null): number | null {
  if (!startedOn || !completedOn) return null;
  const start = Date.parse(`${startedOn}T00:00:00Z`);
  const end = Date.parse(`${completedOn}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  return Math.round((end - start) / 86_400_000) + 1;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const placeName = (brief: ContentBrief) => (brief.state ? `${brief.town}, ${brief.state}` : brief.town);

// What a homeowner would type into a search box. The website post is built
// around it.
export const searchPhrase = (brief: ContentBrief) => `roof replacement in ${placeName(brief)}`;

// The story is what makes a job worth writing about: why the roof was
// replaced, what the crew found, what stood out. Without any of it there is
// nothing for a website post to say that the last one did not.
export function storyFacts(brief: ContentBrief): string[] {
  const facts: string[] = [];
  if (brief.replacementReason) facts.push(`Why the roof was replaced: ${brief.replacementReason}`);
  if (brief.crewFindings) facts.push(`What the crew found and did: ${brief.crewFindings}`);
  if (brief.layersRemoved && brief.layersRemoved > 1) {
    facts.push(`The old roof had ${brief.layersRemoved} layers of shingles, all removed down to the wood deck.`);
  }
  if (brief.deckingSheetsReplaced && brief.deckingSheetsReplaced > 0) {
    facts.push(`${plural(brief.deckingSheetsReplaced, "sheet", "sheets")} of soft or rotted roof decking were replaced.`);
  }
  if (brief.featureNote) facts.push(`From the production manager: ${brief.featureNote}`);
  return facts;
}

export const hasStory = (brief: ContentBrief) => storyFacts(brief).length > 0;

// Supporting detail, already in a homeowner's words: square feet, not
// squares; "steep", not a pitch ratio.
export function detailFacts(brief: ContentBrief): string[] {
  const facts: string[] = [];
  const finished = monthAndYear(brief.installCompletedOn);
  if (finished) facts.push(`Finished in ${finished}.`);
  if (brief.shingleLine) facts.push(`New shingles: ${brief.shingleLine}.`);
  if (brief.squares && brief.squares > 0) {
    const squareFeet = (Math.round(brief.squares) * 100).toLocaleString("en-US");
    facts.push(`Roof area: about ${squareFeet} square feet.`);
  }
  if (brief.pitch12 && brief.pitch12 >= 8) facts.push("The roof is steep.");
  const days = installDayCount(brief.installStartedOn, brief.installCompletedOn);
  if (days) facts.push(`Time on site: ${plural(days, "day", "days")}.`);
  if (brief.layersRemoved === 1) facts.push("The old roof was removed down to the wood deck.");
  return facts;
}

function closingLine(brief: ContentBrief): string {
  return brief.link ? `${brief.callToAction}: ${brief.link}` : `${brief.callToAction}.`;
}

export function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length <= 80 ? slug : slug.slice(0, 80).replace(/-[^-]*$/, "");
}

export function clampAtWord(text: string, max: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  return trimmed.slice(0, max + 1).replace(/\s+\S*$/, "").replace(/[\s,;:]+$/, "");
}

export function contentSlug(brief: ContentBrief): string {
  return slugify([`roof replacement ${placeName(brief)}`, monthAndYear(brief.installCompletedOn)].filter(Boolean).join(" "));
}

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

// The built-in wording. It is plain on purpose: a correct starting point for
// a person to edit, used when no model is configured or a model's draft
// fails a check. A job with no story gets no website post at all.
export function templateDrafts(brief: ContentBrief): ContentDraft[] {
  const place = placeName(brief);
  const finished = monthAndYear(brief.installCompletedOn);
  const closing = closingLine(brief);
  const days = installDayCount(brief.installStartedOn, brief.installCompletedOn);
  const work = [
    brief.crewFindings ? sentence(brief.crewFindings) : null,
    brief.layersRemoved && brief.layersRemoved > 1
      ? `The old roof had ${brief.layersRemoved} layers of shingles, and we took all of them off down to the wood deck.`
      : null,
    brief.deckingSheetsReplaced && brief.deckingSheetsReplaced > 0
      ? `We replaced ${plural(brief.deckingSheetsReplaced, "sheet", "sheets")} of decking that had gone soft.`
      : null,
    brief.featureNote ? sentence(brief.featureNote) : null,
  ].filter(Boolean);
  const newRoof = [
    brief.shingleLine ? `The new roof is ${brief.shingleLine} shingles.` : null,
    days ? `The crew was on site for ${plural(days, "day", "days")}.` : null,
  ].filter(Boolean);
  const shortStory = brief.featureNote ?? brief.crewFindings ?? brief.replacementReason;

  const drafts: ContentDraft[] = [];
  if (hasStory(brief)) {
    const longTitle = brief.shingleLine ? `${brief.shingleLine} Roof Replacement in ${place}` : null;
    const title = longTitle && longTitle.length <= 60 ? longTitle : `Roof Replacement in ${place}`;
    const body = [
      `We finished a ${searchPhrase(brief)}${finished ? ` in ${finished}` : ""}.`,
      brief.replacementReason ? `## Why the roof was replaced\n\n${sentence(brief.replacementReason)}` : null,
      work.length > 0 ? `## What we found and what we did\n\n${work.join(" ")}` : null,
      newRoof.length > 0 ? `## The new roof\n\n${newRoof.join(" ")}` : null,
      `${brief.companyName} replaces roofs across the ${brief.town} area. ${closing}`,
    ]
      .filter(Boolean)
      .join("\n\n");
    drafts.push({
      channel: "project_post",
      title,
      body,
      metaDescription: clampAtWord(`Roof replacement in ${place}${shortStory ? `: ${shortStory}` : "."}`, 155),
      slug: contentSlug(brief),
      imageAltText: clampAtWord(`New ${brief.shingleLine ? `${brief.shingleLine} ` : ""}roof on a home in ${place}`, 125),
      source: "template",
      model: null,
    });
  }

  const facebook = [`Just finished a roof replacement in ${brief.town}.`, shortStory ? sentence(shortStory) : null, closing]
    .filter(Boolean)
    .join("\n\n");
  const googleBusiness = [
    `Roof replacement in ${place}${finished ? `, finished in ${finished}` : ""}.`,
    shortStory ? sentence(shortStory) : newRoof.join(" ") || null,
    closing,
  ]
    .filter(Boolean)
    .join("\n\n");
  const short = { title: null, metaDescription: null, slug: null, imageAltText: null, source: "template", model: null } as const;
  drafts.push({ channel: "facebook", body: facebook, ...short }, { channel: "google_business", body: googleBusiness, ...short });
  return drafts;
}

const shortPieceSchema = z.object({ body: z.string().trim().min(1) });
const modelDraftsSchema = z.object({
  project_post: z
    .object({
      title: z.string().trim().min(1).max(200),
      meta_description: z.string().trim().min(1),
      image_alt_text: z.string().trim().min(1),
      body: z.string().trim().min(1),
    })
    .optional(),
  facebook: shortPieceSchema,
  google_business: shortPieceSchema,
});

// How a draft should read. This is the part to edit when the copy is off:
// it is plain instructions, and every draft is written from it.
export function writingGuide(brief: ContentBrief, withProjectPost: boolean): string[] {
  const phrase = searchPhrase(brief);
  return [
    `Who reads this: a homeowner in or near ${brief.town} who is looking for a roofer or wondering what replacing a roof involves. They do not know roofing terms and do not care about measurements.`,
    "What to write about, most important first: why this roof needed replacing, what the crew found once the old roof was off and what they did about it, what the homeowner has now, and what a neighbor thinking about the same work should take from it.",
    "Measurements are background. Mention the roof's size at most once, in square feet, in passing. Never write the word \"squares\". Never give or explain a pitch number; say the roof is steep only if the details say so. Never put a number in a title or an opening line.",
    ...(withProjectPost
      ? [
          `Website post: people search for "${phrase}". Use that phrase in the title and in the first sentence, and at most once more where it reads naturally. Do not repeat it beyond that or stack other search terms.`,
          "Website post title: under 60 characters, written for a person, no subtitle after a colon.",
          "Website post body: 180 to 300 words. One opening paragraph, then two or three sections. Start each section with a line beginning with \"## \" that is phrased the way a homeowner would say or ask it. Short paragraphs. Separate paragraphs and headings with blank lines.",
          "Website post meta_description: 140 to 155 characters that say what was done and where, in a full sentence, with no call to action.",
          "Website post image_alt_text: one plain sentence under 120 characters describing a photo of the finished roof, naming the town.",
        ]
      : []),
    "Facebook: sound like a neighbor who does roofing, not an advertisement. Open with the most human or specific thing about this job. Two to four short sentences, then the closing line.",
    `Google Business Profile: two or three sentences saying what was done and where. The first sentence contains "${phrase}".`,
  ];
}

export function contentPrompt(brief: ContentBrief): { system: string; user: string } {
  const withProjectPost = hasStory(brief);
  const system = [
    `You write marketing drafts for ${brief.companyName}, a roofing contractor, about one finished job. A person edits and posts them.`,
    `Voice: ${brief.voice}`,
    "",
    "How to write:",
    ...writingGuide(brief, withProjectPost).map((line) => `- ${line}`),
    "",
    "Rules:",
    "- Use only the job's story and details and the company facts below. Do not add materials, warranties, credentials, awards, prices, savings, weather events, reviews or customer quotes that are not given.",
    brief.companyFacts.length > 0
      ? "- Company facts may be used where they fit a sentence naturally: at most two in the website post, at most one in each of the others, never as a list."
      : null,
    "- Never name or describe the homeowner, and never give a street or house number. The town is the most specific place you may name.",
    "- No urgency, no fear, no superlatives, no exclamation marks, no hashtags, no emoji, no em dashes.",
    "- The three pieces must not share an opening or reuse each other's sentences.",
    `- End each piece with this line exactly, on its own line: ${closingLine(brief)}`,
    `- Stay under ${CHANNEL_MAX_LENGTH.facebook} characters for Facebook and ${CHANNEL_MAX_LENGTH.google_business} for Google Business Profile.`,
  ]
    .filter((line) => line !== null)
    .join("\n");
  const story = storyFacts(brief);
  const user = [
    `Job: a roof replacement in ${placeName(brief)}.`,
    "",
    story.length > 0 ? "Story:" : "Story: none was recorded for this job. Keep the pieces short and plain; do not invent one.",
    ...story.map((fact) => `- ${fact}`),
    "",
    "Details:",
    ...detailFacts(brief).map((fact) => `- ${fact}`),
    brief.photoCount > 0 ? `- ${plural(brief.photoCount, "photo", "photos")} of the job will be posted with each piece.` : null,
    ...(brief.companyFacts.length > 0 ? ["", "Company facts:", ...brief.companyFacts.map((fact) => `- ${fact}`)] : []),
    "",
    withProjectPost
      ? "Write the website post, the Facebook post and the Google Business Profile post."
      : "Write the Facebook post and the Google Business Profile post only. There is not enough here for a website post.",
  ]
    .filter((line) => line !== null)
    .join("\n");
  return { system, user };
}

export type DraftCheck = { ok: true } | { ok: false; reason: string };

// A model's draft is kept only if it stays inside the limits, says nothing
// private and does not read like a spec sheet. Anything else falls back to
// the built-in wording.
export function checkDraft(
  draft: Pick<ContentDraft, "channel" | "title" | "body"> & Partial<Pick<ContentDraft, "metaDescription" | "imageAltText">>,
  terms: readonly string[],
): DraftCheck {
  const text = [draft.title, draft.body, draft.metaDescription, draft.imageAltText].filter(Boolean).join("\n");
  if (draft.body.length > CHANNEL_MAX_LENGTH[draft.channel]) return { ok: false, reason: "too long" };
  if (draft.title && draft.title.length > 70) return { ok: false, reason: "title too long" };
  if (findPrivateTerm(text, terms)) return { ok: false, reason: "private detail" };
  if (/\$\s?\d/.test(text)) return { ok: false, reason: "price" };
  if (/—/.test(text)) return { ok: false, reason: "em dash" };
  if (/\bsquares\b|\d-square\b|\b\d{1,2}\/12\b/i.test(text)) return { ok: false, reason: "roofing jargon" };
  return { ok: true };
}

// The reply is constrained to this schema with the API's structured
// outputs, so it is always valid JSON in the shape below. Asking for JSON as
// plain text broke on the first quotation mark inside a draft, and forcing a
// tool call is refused with a 400 by the current Sonnet and Opus models.
const stringField = (description: string) => ({ type: "string", description });
const shortPiece = (description: string) => ({
  type: "object",
  properties: { body: stringField(description) },
  required: ["body"],
  additionalProperties: false,
});
function draftsSchema(withProjectPost: boolean) {
  return {
    type: "object",
    properties: {
      ...(withProjectPost
        ? {
            project_post: {
              type: "object",
              properties: {
                title: stringField("Title of the website post."),
                meta_description: stringField("Search result description for the website post."),
                image_alt_text: stringField("Alt text for a photo of the finished roof."),
                body: stringField("The website post, with section headings on lines starting with '## '."),
              },
              required: ["title", "meta_description", "image_alt_text", "body"],
              additionalProperties: false,
            },
          }
        : {}),
      facebook: shortPiece("The Facebook post."),
      google_business: shortPiece("The Google Business Profile post."),
    },
    required: [...(withProjectPost ? ["project_post"] : []), "facebook", "google_business"],
    additionalProperties: false,
  };
}

function parseModelJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("no JSON in the reply");
  return JSON.parse(text.slice(start, end + 1));
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export const CONTENT_EFFORTS = ["low", "medium", "high"] as const;
export type ContentEffort = (typeof CONTENT_EFFORTS)[number];

export type ModelConfig = { apiKey: string; model: string; effort?: ContentEffort };

// The current models think before they write, and that thinking is billed
// and counted as output. CLOSEOUT_CONTENT_EFFORT (low, medium or high) turns
// it down; unset, the model's own default applies.
export function readModelConfig(environment: Environment): ModelConfig | null {
  const apiKey = environment.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) return null;
  const effort = CONTENT_EFFORTS.find((level) => level === environment.CLOSEOUT_CONTENT_EFFORT?.trim().toLowerCase());
  return {
    apiKey,
    model: environment.CLOSEOUT_CONTENT_MODEL?.trim() || DEFAULT_CONTENT_MODEL,
    ...(effort ? { effort } : {}),
  };
}

// Room for the model's thinking as well as the drafts. Thinking counts
// toward this limit even though it is not returned; at 2,500 the model
// regularly used it all up before writing anything. The drafts themselves
// are well under 1,500 tokens.
export const MODEL_MAX_TOKENS = 12_000;

async function requestModelDrafts(brief: ContentBrief, config: ModelConfig, fetchFn: FetchLike): Promise<ContentDraft[]> {
  const prompt = contentPrompt(brief);
  const withProjectPost = hasStory(brief);
  const response = await fetchFn("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": config.apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: MODEL_MAX_TOKENS,
      system: prompt.system,
      messages: [{ role: "user", content: prompt.user }],
      output_config: {
        format: { type: "json_schema", schema: draftsSchema(withProjectPost) },
        ...(config.effort ? { effort: config.effort } : {}),
      },
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) {
    // The API's own message says what was wrong with the request. It never
    // contains the key.
    const detail = await response
      .json()
      .then((body: { error?: { message?: unknown } }) => (typeof body.error?.message === "string" ? body.error.message : ""))
      .catch(() => "");
    throw new Error(`model request failed with ${response.status}${detail ? `: ${detail.slice(0, 160)}` : ""}`);
  }
  const payload = (await response.json()) as {
    stop_reason?: string;
    content?: { type?: string; text?: string }[];
  };
  if (payload.stop_reason === "max_tokens") {
    throw new Error("the model ran out of room before finishing; set CLOSEOUT_CONTENT_EFFORT=low to leave it more");
  }
  if (payload.stop_reason === "refusal") throw new Error("the model declined to write the drafts");
  const text = (payload.content ?? [])
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("");
  const parsed = modelDraftsSchema.parse(parseModelJson(text));
  const short = { title: null, metaDescription: null, slug: null, imageAltText: null, source: "model", model: config.model } as const;
  const drafts: ContentDraft[] = [
    { channel: "facebook", body: parsed.facebook.body, ...short },
    { channel: "google_business", body: parsed.google_business.body, ...short },
  ];
  if (withProjectPost && parsed.project_post) {
    drafts.unshift({
      channel: "project_post",
      title: parsed.project_post.title,
      body: parsed.project_post.body,
      metaDescription: clampAtWord(parsed.project_post.meta_description, 160),
      // The address is built here so it is always valid and predictable.
      slug: contentSlug(brief),
      imageAltText: clampAtWord(parsed.project_post.image_alt_text, 125),
      source: "model",
      model: config.model,
    });
  }
  return drafts;
}

export type GeneratedContent = { drafts: ContentDraft[]; notes: string[] };

export const NO_STORY_NOTE =
  "No website post was drafted: this closeout does not say why the roof was replaced or what the crew found. Add that below and write new drafts.";

// The drafts for one brief: a website post when the job has a story, plus a
// Facebook post and a Google Business Profile post. A model writes them when
// one is configured; each of its drafts that fails a check is replaced by
// the built-in wording for that channel, and a failed request falls back
// for all of them.
export async function generateContentDrafts(
  brief: ContentBrief,
  terms: readonly string[],
  options: { model: ModelConfig | null; fetchFn?: FetchLike },
): Promise<GeneratedContent> {
  const fallback = templateDrafts(brief);
  const notes: string[] = hasStory(brief) ? [] : [NO_STORY_NOTE];
  if (!options.model) return { drafts: fallback, notes };

  let written: ContentDraft[];
  try {
    written = await requestModelDrafts(brief, options.model, options.fetchFn ?? ((input, init) => fetch(input, init)));
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown error";
    return { drafts: fallback, notes: [...notes, `Model draft failed (${reason.slice(0, 240)}); used the built-in wording.`] };
  }

  const drafts = fallback.map((template) => {
    const candidate = written.find((draft) => draft.channel === template.channel);
    if (!candidate) return template;
    const check = checkDraft(candidate, terms);
    if (check.ok) return candidate;
    notes.push(`${CHANNEL_LABEL[template.channel]}: model draft rejected (${check.reason}); used the built-in wording.`);
    return template;
  });
  return { drafts, notes };
}
