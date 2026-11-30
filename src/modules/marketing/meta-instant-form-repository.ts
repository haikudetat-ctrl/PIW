import "server-only";
import { z } from "zod";
import { createServiceClient } from "@/lib/supabase/service";
import type { ParsedInstantFormLead } from "./meta-instant-forms";
import { metaCrmStages, type MetaCrmBatchResult, type MetaCrmEvent } from "./meta-crm-events";
import type { SeedAudienceSourceRow } from "./meta-seed-audience";

type RpcResponse = PromiseLike<{ data: unknown; error: unknown }>;
type LatestQuery = {
  select(columns: string): LatestQuery;
  eq(column: string, value: string): LatestQuery;
  order(column: string, options: { ascending: boolean }): LatestQuery;
  limit(count: number): LatestQuery;
  maybeSingle(): PromiseLike<{ data: unknown; error: unknown }>;
};
type Client = {
  rpc(name: string, args: Record<string, unknown>): RpcResponse;
  from(table: "meta_instant_form_leads"): LatestQuery;
};

export class MetaInstantFormRepositoryError extends Error {
  constructor(operation: string) {
    super(`Meta instant form persistence failed during ${operation}`);
    this.name = "MetaInstantFormRepositoryError";
  }
}

const importRowsSchema = z.array(z.object({
  form_lead_id: z.uuid(),
  lead_id: z.uuid().nullable(),
  is_new: z.boolean(),
})).length(1);

const claimRowsSchema = z.array(z.object({
  delivery_id: z.uuid(),
  meta_lead_id: z.string().regex(/^\d{6,20}$/),
  stage: z.enum(metaCrmStages),
  event_time: z.string(),
  value: z.union([z.number(), z.string()]).nullable(),
  email_normalized: z.string().nullable(),
  phone_e164: z.string().nullable(),
}));

const SEED_PAGE_SIZE = 1000;

const seedRowsSchema = z.array(z.object({
  contact_jnid: z.string(),
  email_normalized: z.string().nullable(),
  phone_normalized: z.string().nullable(),
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  zip: z.string().nullable(),
  state_text: z.string().nullable(),
  lookalike_value: z.union([z.number(), z.string()]),
}).passthrough());

export interface MetaInstantFormRepository {
  latestImportedAt(companyId: string, formId: string): Promise<Date | null>;
  importLead(companyId: string, lead: ParsedInstantFormLead): Promise<{ isNew: boolean }>;
  queueOutcomes(companyId: string): Promise<number>;
  claimOutcomes(limit: number): Promise<MetaCrmEvent[]>;
  completeOutcomes(deliveryIds: string[], result: MetaCrmBatchResult): Promise<void>;
  seedAudienceRows(companyId: string, months: number, quotedFloorValue: number): Promise<SeedAudienceSourceRow[]>;
}

export class SupabaseMetaInstantFormRepository implements MetaInstantFormRepository {
  constructor(
    private readonly client: Client = createServiceClient() as unknown as Client,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  async latestImportedAt(companyId: string, formId: string): Promise<Date | null> {
    const { data, error } = await this.client
      .from("meta_instant_form_leads")
      .select("meta_created_at")
      .eq("company_id", companyId)
      .eq("form_id", formId)
      .order("meta_created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new MetaInstantFormRepositoryError("latestImportedAt");
    const parsed = z.object({ meta_created_at: z.string() }).nullable().safeParse(data);
    if (!parsed.success) throw new MetaInstantFormRepositoryError("latestImportedAt");
    return parsed.data ? new Date(parsed.data.meta_created_at) : null;
  }

  async importLead(companyId: string, lead: ParsedInstantFormLead) {
    const { data, error } = await this.client.rpc("import_meta_instant_form_lead", {
      p_company_id: companyId,
      p_meta_lead_id: lead.metaLeadId,
      p_form_id: lead.formId,
      p_page_id: null,
      p_ad_id: lead.adId,
      p_ad_name: lead.adName,
      p_adset_id: lead.adsetId,
      p_adset_name: lead.adsetName,
      p_campaign_id: lead.campaignId,
      p_campaign_name: lead.campaignName,
      p_platform: lead.platform,
      p_is_organic: lead.isOrganic,
      p_meta_created_at: lead.metaCreatedAt,
      p_field_data: lead.fieldData,
      p_ownership: lead.ownership,
      p_name: lead.name,
      p_phone: lead.phone,
      p_phone_e164: lead.phoneE164,
      p_email: lead.email,
      p_email_normalized: lead.emailNormalized,
      p_submitted_address: lead.submittedAddress,
      p_zip: lead.zip,
      p_state_code: lead.stateCode,
    });
    const parsed = importRowsSchema.safeParse(data);
    if (error || !parsed.success) throw new MetaInstantFormRepositoryError("importLead");
    return { isNew: parsed.data[0].is_new };
  }

  async queueOutcomes(companyId: string) {
    const { data, error } = await this.client.rpc("queue_meta_crm_outcomes", {
      p_company_id: companyId,
      p_observed_at: this.now(),
    });
    const parsed = z.number().int().nonnegative().safeParse(data);
    if (error || !parsed.success) throw new MetaInstantFormRepositoryError("queueOutcomes");
    return parsed.data;
  }

  async claimOutcomes(limit: number): Promise<MetaCrmEvent[]> {
    const { data, error } = await this.client.rpc("claim_meta_crm_event_deliveries", {
      p_limit: limit,
      p_claimed_at: this.now(),
    });
    const parsed = claimRowsSchema.safeParse(data);
    if (error || !parsed.success) throw new MetaInstantFormRepositoryError("claimOutcomes");
    return parsed.data.map((row) => ({
      deliveryId: row.delivery_id,
      metaLeadId: row.meta_lead_id,
      stage: row.stage,
      eventTime: row.event_time,
      value: row.value === null ? null : Number(row.value),
      emailNormalized: row.email_normalized,
      phoneE164: row.phone_e164,
    }));
  }

  async completeOutcomes(deliveryIds: string[], result: MetaCrmBatchResult) {
    if (!deliveryIds.length) return;
    const { error } = await this.client.rpc("complete_meta_crm_event_deliveries", {
      p_delivery_ids: deliveryIds,
      p_status: result.outcome,
      p_meta_http_status: result.httpStatus,
      p_diagnostic: result.diagnostic.slice(0, 128),
      p_completed_at: this.now(),
    });
    if (error) throw new MetaInstantFormRepositoryError("completeOutcomes");
  }

  async seedAudienceRows(companyId: string, months: number, quotedFloorValue: number) {
    const rows: SeedAudienceSourceRow[] = [];
    let after: string | null = null;
    for (let page = 0; page < 100; page += 1) {
      const { data, error } = await this.client.rpc("meta_seed_audience_rows", {
        p_company_id: companyId,
        p_months: months,
        p_quoted_floor_value: quotedFloorValue,
        p_after_jnid: after,
        p_limit: SEED_PAGE_SIZE,
      });
      const parsed = seedRowsSchema.safeParse(data);
      if (error || !parsed.success) throw new MetaInstantFormRepositoryError("seedAudienceRows");
      rows.push(...parsed.data.map((row) => ({
        emailNormalized: row.email_normalized,
        phoneNormalized: row.phone_normalized,
        firstName: row.first_name,
        lastName: row.last_name,
        zip: row.zip,
        state: row.state_text,
        lookalikeValue: Number(row.lookalike_value),
      })));
      if (parsed.data.length < SEED_PAGE_SIZE) return rows;
      after = parsed.data[parsed.data.length - 1].contact_jnid;
    }
    throw new MetaInstantFormRepositoryError("seedAudienceRows");
  }
}
