import { z } from "zod";
import { normalizeMetaPhone } from "./meta-events";

// Meta instant form (Lead Ads) leads, read from the Graph API.
// Docs: https://developers.facebook.com/docs/marketing-api/guides/lead-ads/retrieving

const META_GRAPH_ORIGIN = "https://graph.facebook.com";
const META_REQUEST_TIMEOUT_MS = 10_000;
const MAX_PAGES_PER_FORM = 50;

const LEAD_FIELDS = [
  "id",
  "created_time",
  "field_data",
  "form_id",
  "ad_id",
  "ad_name",
  "adset_id",
  "adset_name",
  "campaign_id",
  "campaign_name",
  "platform",
  "is_organic",
].join(",");

const fieldDataSchema = z.array(z.object({
  name: z.string(),
  values: z.array(z.string()).default([]),
}).passthrough());

export const metaFormLeadSchema = z.object({
  id: z.string().regex(/^\d{6,20}$/),
  created_time: z.string(),
  field_data: fieldDataSchema.default([]),
  form_id: z.string().regex(/^\d{1,20}$/).optional(),
  ad_id: z.string().optional(),
  ad_name: z.string().optional(),
  adset_id: z.string().optional(),
  adset_name: z.string().optional(),
  campaign_id: z.string().optional(),
  campaign_name: z.string().optional(),
  platform: z.string().optional(),
  is_organic: z.boolean().optional(),
}).passthrough();

export type MetaFormLead = z.infer<typeof metaFormLeadSchema>;
export type FormField = z.infer<typeof fieldDataSchema>[number];
export type Ownership = "owner" | "renter" | "unknown";

const pageSchema = z.object({
  data: z.array(z.unknown()),
  paging: z.object({ next: z.string().optional() }).optional(),
});

export type ParsedInstantFormLead = {
  metaLeadId: string;
  formId: string;
  metaCreatedAt: string;
  adId: string | null;
  adName: string | null;
  adsetId: string | null;
  adsetName: string | null;
  campaignId: string | null;
  campaignName: string | null;
  platform: string | null;
  isOrganic: boolean | null;
  fieldData: FormField[];
  ownership: Ownership;
  name: string | null;
  phone: string | null;
  phoneE164: string | null;
  email: string | null;
  emailNormalized: string | null;
  submittedAddress: string | null;
  zip: string | null;
  stateCode: string | null;
};

function firstValue(fields: FormField[], ...names: string[]): string | null {
  for (const name of names) {
    const field = fields.find((candidate) => candidate.name.toLowerCase() === name);
    const value = field?.values.find((entry) => entry.trim())?.trim();
    if (value) return value;
  }
  return null;
}

/**
 * Reads the own-or-rent answer. Custom questions get keys Meta derives from the
 * question text ("do_you_own_or_rent_your_home?"), so the question is found by
 * its words and the answer read by its words. Anything unclear stays unknown:
 * a wrong "renter" tells Meta to avoid a real homeowner.
 */
export function readOwnership(fields: FormField[]): Ownership {
  const question = fields.find((field) => {
    const key = field.name.toLowerCase().replace(/[_?]+/g, " ");
    return /\b(own|owner|homeowner|rent|renter|renting)\b/.test(key);
  });
  const answer = question?.values.find((value) => value.trim())?.trim().toLowerCase();
  if (!question || !answer) return "unknown";

  const key = question.name.toLowerCase();
  if (/\b(rent|renter|renting|tenant|lease)\b/.test(answer)) return "renter";
  if (/\b(own|owner|homeowner|i own)\b/.test(answer)) return "owner";
  // Yes or no only makes sense for a question that asks about owning.
  const asksOwnOnly = /own/.test(key) && !/rent/.test(key);
  if (asksOwnOnly && /^(yes|y|si|sí)\b/.test(answer)) return "owner";
  if (asksOwnOnly && /^(no|n)\b/.test(answer)) return "renter";
  return "unknown";
}

function normalizedEmail(value: string | null): string | null {
  const email = value?.trim().toLowerCase();
  return email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function e164(value: string | null): string | null {
  if (!value) return null;
  try {
    return `+${normalizeMetaPhone(value, "US")}`;
  } catch {
    return null;
  }
}

function stateCode(value: string | null): string | null {
  const state = value?.trim().toUpperCase();
  return state && /^[A-Z]{2}$/.test(state) ? state : null;
}

function zipCode(value: string | null): string | null {
  const match = value?.trim().match(/^(\d{5})(?:-\d{4})?$/);
  return match ? match[1] : null;
}

export function parseInstantFormLead(raw: unknown, fallbackFormId: string): ParsedInstantFormLead {
  const lead = metaFormLeadSchema.parse(raw);
  const fields = lead.field_data;
  const createdAt = Date.parse(lead.created_time.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  if (!Number.isFinite(createdAt)) throw new Error("Invalid Meta lead created_time");

  const fullName = firstValue(fields, "full_name")
    ?? ([firstValue(fields, "first_name"), firstValue(fields, "last_name")].filter(Boolean).join(" ") || null);
  const phone = firstValue(fields, "phone_number", "phone");
  const email = firstValue(fields, "email", "work_email");
  const street = firstValue(fields, "street_address", "address");
  const city = firstValue(fields, "city");
  const rawState = firstValue(fields, "state", "province");
  const rawZip = firstValue(fields, "zip_code", "zip", "post_code", "postal_code");
  const address = [street, city, [rawState, rawZip].filter(Boolean).join(" ")]
    .filter((part) => part && part.trim())
    .join(", ");

  return {
    metaLeadId: lead.id,
    formId: lead.form_id ?? fallbackFormId,
    metaCreatedAt: new Date(createdAt).toISOString(),
    adId: lead.ad_id ?? null,
    adName: lead.ad_name ?? null,
    adsetId: lead.adset_id ?? null,
    adsetName: lead.adset_name ?? null,
    campaignId: lead.campaign_id ?? null,
    campaignName: lead.campaign_name ?? null,
    platform: lead.platform ?? null,
    isOrganic: lead.is_organic ?? null,
    fieldData: fields,
    ownership: readOwnership(fields),
    name: fullName,
    phone,
    phoneE164: e164(phone),
    email,
    emailNormalized: normalizedEmail(email),
    submittedAddress: address || null,
    zip: zipCode(rawZip),
    stateCode: stateCode(rawState),
  };
}

export class MetaGraphError extends Error {
  constructor(readonly status: number | null, readonly category: string) {
    super(`Meta Graph request failed: ${category}`);
    this.name = "MetaGraphError";
  }
}

export class MetaLeadsClient {
  constructor(private readonly config: {
    accessToken: string;
    graphApiVersion: string;
    fetchImpl?: typeof fetch;
  }) {
    if (!/^v\d+\.\d+$/.test(config.graphApiVersion)) throw new Error("Invalid Graph API version");
    if (!config.accessToken.trim()) throw new Error("Missing Meta access token");
  }

  /** Every lead on the form created after `since`, oldest pages last. */
  async listFormLeads(formId: string, since: Date): Promise<unknown[]> {
    if (!/^\d{1,20}$/.test(formId)) throw new Error("Invalid Meta form ID");
    const url = new URL(`${META_GRAPH_ORIGIN}/${this.config.graphApiVersion}/${formId}/leads`);
    url.searchParams.set("fields", LEAD_FIELDS);
    url.searchParams.set("limit", "100");
    url.searchParams.set("filtering", JSON.stringify([{
      field: "time_created",
      operator: "GREATER_THAN",
      value: Math.floor(since.getTime() / 1000),
    }]));

    const leads: unknown[] = [];
    let next: string | undefined = url.toString();
    for (let page = 0; next && page < MAX_PAGES_PER_FORM; page += 1) {
      const body = await this.get(next);
      const parsed = pageSchema.safeParse(body);
      if (!parsed.success) throw new MetaGraphError(200, "invalid_page");
      leads.push(...parsed.data.data);
      next = parsed.data.paging?.next;
      // Paging links come from Meta; refuse anything that is not the Graph API.
      if (next && new URL(next).origin !== META_GRAPH_ORIGIN) throw new MetaGraphError(200, "invalid_paging");
    }
    return leads;
  }

  private async get(target: string): Promise<unknown> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), META_REQUEST_TIMEOUT_MS);
    try {
      const response = await (this.config.fetchImpl ?? fetch)(target, {
        headers: { authorization: `Bearer ${this.config.accessToken}` },
        signal: controller.signal,
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        const code = z.object({ error: z.object({ code: z.number() }) }).safeParse(body);
        throw new MetaGraphError(
          response.status,
          code.success ? `meta_error:${code.data.error.code}` : `http_${response.status}`,
        );
      }
      return body;
    } catch (error) {
      if (error instanceof MetaGraphError) throw error;
      throw new MetaGraphError(null, controller.signal.aborted ? "timeout" : "network_error");
    } finally {
      clearTimeout(timeout);
    }
  }
}
