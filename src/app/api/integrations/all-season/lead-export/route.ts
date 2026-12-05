import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { parseServerEnv } from "@/lib/env/server";
import { createServiceClient } from "@/lib/supabase/service";
import { allSeasonSecretsMatch } from "@/modules/leads/all-season-intake-secret";

// Read-only feed of All Season's leads for the shared lead sheet. A Google
// Apps Script in that sheet pulls the whole list every 15 minutes with a bearer
// token and upserts rows by lead key, so stage changes show up and a missed
// pull heals on the next one. leads.updated_at has no trigger, so `since`
// filters on created_at and only narrows a pull; it is not a change cursor.
const MAX_LEADS = 2_000;

const querySchema = z.object({
  since: z.iso.datetime({ offset: true }).optional(),
});

export type AllSeasonLeadExportRow = {
  id: string;
  received_at: string;
  source_system: string | null;
  name: string;
  phone: string | null;
  email: string | null;
  address: string;
  service_requested: string | null;
  stage: string;
  original_lead_source: string | null;
  campaign: string | null;
  utm_source: string | null;
  utm_campaign: string | null;
  meta_lead_id: string | null;
  ownership: string | null;
  meta_form_id: string | null;
  updated_at: string;
};

type Dependencies = {
  expectedToken: string;
  listLeads: (input: { since: string | null; limit: number }) => Promise<AllSeasonLeadExportRow[]>;
  reportError?: (error: unknown) => void;
};

function bearerToken(request: Request): string {
  const match = request.headers.get("authorization")?.match(/^Bearer ([^\s]+)$/);
  return match?.[1] ?? "";
}

export async function handleAllSeasonLeadExportRequest(request: NextRequest, dependencies: Dependencies) {
  if (!allSeasonSecretsMatch(bearerToken(request), dependencies.expectedToken)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const parsed = querySchema.safeParse({
    since: request.nextUrl.searchParams.get("since") ?? undefined,
  });
  if (!parsed.success) {
    return NextResponse.json({ error: "since must be an ISO 8601 datetime" }, { status: 400 });
  }
  try {
    const leads = await dependencies.listLeads({ since: parsed.data.since ?? null, limit: MAX_LEADS });
    return NextResponse.json(
      { leads, truncated: leads.length >= MAX_LEADS },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    (dependencies.reportError ?? console.error)(error);
    return NextResponse.json({ error: "Lead export is temporarily unavailable" }, { status: 503 });
  }
}

type LeadRow = {
  id: string;
  created_at: string;
  updated_at: string;
  source_submitted_at: string | null;
  source_system: string | null;
  name: string;
  phone: string | null;
  phone_e164: string | null;
  email: string | null;
  submitted_address: string;
  service_requested: string | null;
  stage: string;
  original_lead_source: string | null;
  campaign: string | null;
  utm_source: string | null;
  utm_campaign: string | null;
  meta_lead_id: string | null;
  meta_instant_form_leads: { ownership: string; form_id: string; meta_lead_id: string }[] | null;
};

export function toExportRow(row: LeadRow): AllSeasonLeadExportRow {
  const instantForm = row.meta_instant_form_leads?.[0] ?? null;
  return {
    id: row.id,
    received_at: row.source_submitted_at ?? row.created_at,
    source_system: row.source_system,
    name: row.name,
    phone: row.phone_e164 ?? row.phone,
    email: row.email,
    address: row.submitted_address,
    service_requested: row.service_requested,
    stage: row.stage,
    original_lead_source: row.original_lead_source,
    campaign: row.campaign,
    utm_source: row.utm_source,
    utm_campaign: row.utm_campaign,
    meta_lead_id: row.meta_lead_id ?? instantForm?.meta_lead_id ?? null,
    ownership: instantForm?.ownership ?? null,
    meta_form_id: instantForm?.form_id ?? null,
    updated_at: row.updated_at,
  };
}

export async function GET(request: NextRequest) {
  const environment = parseServerEnv(process.env);
  const companyId = environment.ALL_SEASON_INTAKE_COMPANY_ID;
  if (!environment.ALL_SEASON_LEAD_EXPORT_TOKEN || !companyId) {
    return NextResponse.json({ error: "Lead export is not configured" }, { status: 503 });
  }
  return handleAllSeasonLeadExportRequest(request, {
    expectedToken: environment.ALL_SEASON_LEAD_EXPORT_TOKEN,
    listLeads: async ({ since, limit }) => {
      let query = createServiceClient()
        .from("leads")
        .select(
          "id, created_at, updated_at, source_submitted_at, source_system, name, phone, phone_e164, email, "
          + "submitted_address, service_requested, stage, original_lead_source, campaign, utm_source, "
          + "utm_campaign, meta_lead_id, meta_instant_form_leads(ownership, form_id, meta_lead_id)",
        )
        .eq("company_id", companyId)
        .eq("is_test", false)
        .order("created_at", { ascending: true })
        .limit(limit);
      if (since) query = query.gte("created_at", since);
      const { data, error } = await query;
      if (error) throw error;
      return (data as unknown as LeadRow[]).map(toExportRow);
    },
  });
}
