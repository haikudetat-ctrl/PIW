import { z } from "zod";

// Marketing drafts from a closed-out job: a project post for the website, a
// Facebook post and a Google Business Profile post. Everything here is pure
// so the wording rules can be tested without a database or a network.
//
// What may appear in a draft: the town, the roof, the work done, and the one
// line the production manager wrote for this purpose. What may not: the
// homeowner's name, the street address, the sales rep, prices, or the
// internal production notes. The brief never carries those, and every draft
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
  photoCount: number;
  voice: string;
  callToAction: string;
  link: string | null;
};

export type ContentDraft = {
  channel: ContentChannel;
  title: string | null;
  body: string;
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
    homeownerName: string | null;
    selectedPhotoCount: number;
  };
  roofrPitch12: number | null;
  settings: { voice: string | null; callToAction: string | null; link: string | null } | null;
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
  // The manager's line is used as written, so it is dropped if it names the
  // homeowner or the street.
  const note = clean(input.closeout.featureNote);
  const featureNote = note && !findPrivateTerm(note, terms) ? note : null;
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

// The facts of the job as short sentences. Both the built-in wording and the
// model start from this list, so neither can say more than the closeout does.
export function briefFacts(brief: ContentBrief): string[] {
  const facts: string[] = [];
  const place = brief.state ? `${brief.town}, ${brief.state}` : brief.town;
  const finished = monthAndYear(brief.installCompletedOn);
  facts.push(finished ? `Roof replacement in ${place}, finished in ${finished}.` : `Roof replacement in ${place}.`);
  if (brief.squares && brief.squares > 0) {
    const squareFeet = Math.round(brief.squares * 100).toLocaleString("en-US");
    const pitch = brief.pitch12 && brief.pitch12 > 0 ? ` at a ${brief.pitch12}/12 pitch` : "";
    facts.push(`The roof is about ${Number(brief.squares.toFixed(1))} squares (${squareFeet} square feet)${pitch}.`);
  }
  const days = installDayCount(brief.installStartedOn, brief.installCompletedOn);
  if (days) facts.push(`The crew was on site for ${plural(days, "day", "days")}.`);
  if (brief.layersRemoved && brief.layersRemoved > 0) {
    facts.push(`We removed ${plural(brief.layersRemoved, "layer", "layers")} of old roofing down to the deck.`);
  }
  if (brief.deckingSheetsReplaced && brief.deckingSheetsReplaced > 0) {
    facts.push(`We replaced ${plural(brief.deckingSheetsReplaced, "sheet", "sheets")} of roof decking that had gone soft.`);
  }
  if (brief.shingleLine) facts.push(`The new roof is ${brief.shingleLine} shingles.`);
  return facts;
}

function closingLine(brief: ContentBrief): string {
  return brief.link ? `${brief.callToAction}: ${brief.link}` : `${brief.callToAction}.`;
}

// The built-in wording. It is plain on purpose: a correct starting point for
// a person to edit, used when no model is configured or a model's draft
// fails a check.
export function templateDrafts(brief: ContentBrief): ContentDraft[] {
  const [headline, ...details] = briefFacts(brief);
  const place = brief.state ? `${brief.town}, ${brief.state}` : brief.town;
  const title = brief.shingleLine ? `${brief.shingleLine} roof replacement in ${place}` : `Roof replacement in ${place}`;
  const closing = closingLine(brief);

  const projectPost = [
    headline,
    details.join(" "),
    brief.featureNote,
    `${brief.companyName} replaces roofs across the ${brief.town} area. ${closing}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const facebook = [
    `Just finished a roof replacement in ${brief.town}.`,
    brief.featureNote ?? details.slice(0, 2).join(" "),
    closing,
  ]
    .filter(Boolean)
    .join("\n\n");

  const googleBusiness = [headline, brief.featureNote ?? details.join(" "), closing].filter(Boolean).join("\n\n");

  return [
    { channel: "project_post", title, body: projectPost, source: "template", model: null },
    { channel: "facebook", title: null, body: facebook, source: "template", model: null },
    { channel: "google_business", title: null, body: googleBusiness, source: "template", model: null },
  ];
}

const modelDraftsSchema = z.object({
  project_post: z.object({ title: z.string().trim().min(1).max(200), body: z.string().trim().min(1) }),
  facebook: z.object({ body: z.string().trim().min(1) }),
  google_business: z.object({ body: z.string().trim().min(1) }),
});

export function contentPrompt(brief: ContentBrief): { system: string; user: string } {
  const system = [
    `You write short marketing drafts for ${brief.companyName}, a roofing contractor, from the facts of one finished job.`,
    `Voice: ${brief.voice}`,
    "Rules:",
    "- Use only the facts given. Do not add materials, warranties, credentials, awards, prices, savings, timelines, weather events, reviews or customer quotes that are not in the facts.",
    "- Never name or describe the homeowner, and never give a street or house number. The town is the most specific place you may name.",
    "- No urgency, no fear, no superlatives, no exclamation marks, no hashtags, no emoji, no em dashes.",
    "- Write for a homeowner in the same town who is wondering what a roof replacement involves.",
    "- Vary the wording between the three pieces. Do not start two of them the same way.",
    `- End each piece with this line exactly: ${closingLine(brief)}`,
    `Hand the three pieces back by calling ${DRAFTS_TOOL_NAME}. Separate paragraphs with a blank line.`,
    `Lengths: project_post body 120 to 250 words in two to four short paragraphs separated by blank lines; facebook body under ${CHANNEL_MAX_LENGTH.facebook} characters; google_business body under ${CHANNEL_MAX_LENGTH.google_business} characters.`,
  ].join("\n");
  const user = [
    "Facts of the job:",
    ...briefFacts(brief).map((fact) => `- ${fact}`),
    brief.featureNote ? `- From the production manager: ${brief.featureNote}` : null,
    brief.photoCount > 0 ? `- ${plural(brief.photoCount, "photo", "photos")} of the job will be posted with each piece.` : null,
  ]
    .filter(Boolean)
    .join("\n");
  return { system, user };
}

export type DraftCheck = { ok: true } | { ok: false; reason: string };

// A model's draft is kept only if it stays inside the limits and says
// nothing private. Anything else falls back to the built-in wording.
export function checkDraft(draft: Pick<ContentDraft, "channel" | "title" | "body">, terms: readonly string[]): DraftCheck {
  const text = `${draft.title ?? ""}\n${draft.body}`;
  if (draft.body.length > CHANNEL_MAX_LENGTH[draft.channel]) return { ok: false, reason: "too long" };
  if (findPrivateTerm(text, terms)) return { ok: false, reason: "private detail" };
  if (/\$\s?\d/.test(text)) return { ok: false, reason: "price" };
  if (/—/.test(text)) return { ok: false, reason: "em dash" };
  return { ok: true };
}

// The model hands its drafts back through a tool call, so the API returns
// them as an already-parsed object. Asking for JSON as plain text broke on
// the first quotation mark inside a draft.
const DRAFTS_TOOL_NAME = "save_drafts";
const DRAFTS_TOOL = {
  name: DRAFTS_TOOL_NAME,
  description: "Save the three marketing drafts for this job.",
  input_schema: {
    type: "object",
    properties: {
      project_post: {
        type: "object",
        properties: {
          title: { type: "string", description: "Headline for the website project post." },
          body: { type: "string", description: "The website project post." },
        },
        required: ["title", "body"],
      },
      facebook: {
        type: "object",
        properties: { body: { type: "string", description: "The Facebook post." } },
        required: ["body"],
      },
      google_business: {
        type: "object",
        properties: { body: { type: "string", description: "The Google Business Profile post." } },
        required: ["body"],
      },
    },
    required: ["project_post", "facebook", "google_business"],
  },
} as const;

function parseModelJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("no JSON in the reply");
  return JSON.parse(text.slice(start, end + 1));
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export type ModelConfig = { apiKey: string; model: string };

export function readModelConfig(environment: Environment): ModelConfig | null {
  const apiKey = environment.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) return null;
  return { apiKey, model: environment.CLOSEOUT_CONTENT_MODEL?.trim() || DEFAULT_CONTENT_MODEL };
}

async function requestModelDrafts(brief: ContentBrief, config: ModelConfig, fetchFn: FetchLike): Promise<ContentDraft[]> {
  const prompt = contentPrompt(brief);
  const response = await fetchFn("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": config.apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: 2000,
      system: prompt.system,
      messages: [{ role: "user", content: prompt.user }],
      tools: [DRAFTS_TOOL],
      tool_choice: { type: "tool", name: DRAFTS_TOOL_NAME },
    }),
    signal: AbortSignal.timeout(45_000),
  });
  if (!response.ok) throw new Error(`model request failed with ${response.status}`);
  const payload = (await response.json()) as {
    stop_reason?: string;
    content?: { type?: string; text?: string; name?: string; input?: unknown }[];
  };
  if (payload.stop_reason === "max_tokens") throw new Error("the model ran out of room before finishing");
  const blocks = payload.content ?? [];
  const toolCall = blocks.find((block) => block.type === "tool_use" && block.name === DRAFTS_TOOL_NAME);
  // Older replies, or a model that ignores the tool, may still answer in text.
  const raw = toolCall
    ? toolCall.input
    : parseModelJson(
        blocks
          .filter((block) => block.type === "text" && typeof block.text === "string")
          .map((block) => block.text)
          .join(""),
      );
  const parsed = modelDraftsSchema.parse(raw);
  return [
    { channel: "project_post", title: parsed.project_post.title, body: parsed.project_post.body, source: "model", model: config.model },
    { channel: "facebook", title: null, body: parsed.facebook.body, source: "model", model: config.model },
    { channel: "google_business", title: null, body: parsed.google_business.body, source: "model", model: config.model },
  ];
}

export type GeneratedContent = { drafts: ContentDraft[]; notes: string[] };

// Three drafts for one brief. A model writes them when one is configured;
// each of its drafts that fails a check is replaced by the built-in wording
// for that channel, and a failed request falls back for all three.
export async function generateContentDrafts(
  brief: ContentBrief,
  terms: readonly string[],
  options: { model: ModelConfig | null; fetchFn?: FetchLike },
): Promise<GeneratedContent> {
  const fallback = templateDrafts(brief);
  if (!options.model) return { drafts: fallback, notes: [] };

  let written: ContentDraft[];
  try {
    written = await requestModelDrafts(brief, options.model, options.fetchFn ?? ((input, init) => fetch(input, init)));
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown error";
    return { drafts: fallback, notes: [`Model draft failed (${reason.slice(0, 120)}); used the built-in wording.`] };
  }

  const notes: string[] = [];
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
