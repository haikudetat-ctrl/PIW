import type { createServerClient } from "@/lib/supabase/server";
import { normalizePhone } from "./normalize";

type Supabase = Awaited<ReturnType<typeof createServerClient>>;

// "Already in their CRM": the newest LeadMaster record for a phone number, so
// Rake can show that AllSeason's reps are already working a lead.

export type LeadMasterActivity = {
  phone: string;
  stage: string | null;
  salesRep: string | null;
  campaign: string | null;
  enteredAt: string;
};

export type LeadMasterActivityRow = {
  phone_normalized: string | null;
  stage: string | null;
  sales_rep: string | null;
  campaign: string | null;
  record_kind: string;
  entered_at: string;
  vendor_updated_at: string | null;
};

const PHONE_CHUNK = 100;

function activityTime(row: LeadMasterActivityRow): number {
  return new Date(row.vendor_updated_at ?? row.entered_at).getTime();
}

/**
 * One record per phone: the most recently updated (or entered) one, with an
 * opportunity winning a tie over a lead record because it is further along.
 */
export function latestActivityByPhone(rows: LeadMasterActivityRow[]): Map<string, LeadMasterActivity> {
  const best = new Map<string, LeadMasterActivityRow>();
  for (const row of rows) {
    if (!row.phone_normalized) continue;
    const current = best.get(row.phone_normalized);
    const newer = !current
      || activityTime(row) > activityTime(current)
      || (activityTime(row) === activityTime(current) && row.record_kind === "opportunity" && current.record_kind !== "opportunity");
    if (newer) best.set(row.phone_normalized, row);
  }
  return new Map([...best].map(([phone, row]) => [phone, {
    phone,
    stage: row.stage?.trim().toUpperCase() || null,
    salesRep: row.sales_rep?.trim() || null,
    campaign: row.campaign?.trim() || null,
    enteredAt: row.entered_at,
  }]));
}

/** Reads LeadMaster activity for these phone numbers (any format). */
export async function loadLeadMasterActivity(
  supabase: Supabase,
  phones: (string | null | undefined)[],
): Promise<Map<string, LeadMasterActivity>> {
  const normalized = [...new Set(phones.flatMap((phone) => {
    const value = normalizePhone(phone ?? null);
    return value ? [value] : [];
  }))];
  if (!normalized.length) return new Map();
  const rows: LeadMasterActivityRow[] = [];
  for (let start = 0; start < normalized.length; start += PHONE_CHUNK) {
    const { data, error } = await supabase
      .from("leadmaster_records")
      .select("phone_normalized, stage, sales_rep, campaign, record_kind, entered_at, vendor_updated_at")
      .in("phone_normalized", normalized.slice(start, start + PHONE_CHUNK));
    // A missing marker must never break the dashboard; show none instead.
    if (error) return new Map();
    rows.push(...(data ?? []));
  }
  return latestActivityByPhone(rows);
}

export function activityFor(
  activity: Map<string, LeadMasterActivity>,
  phone: string | null | undefined,
): LeadMasterActivity | null {
  const normalized = normalizePhone(phone ?? null);
  return normalized ? activity.get(normalized) ?? null : null;
}

const STAGE_LABELS: Record<string, string> = {
  LEAD: "Lead",
  OPPORTUNITY: "Opportunity",
  WON: "Won",
  LOST: "Lost",
};

export function stageLabel(stage: string | null): string | null {
  if (!stage) return null;
  return STAGE_LABELS[stage] ?? stage.charAt(0) + stage.slice(1).toLowerCase();
}

/** "In LeadMaster · Pete Thomas · Opportunity" */
export function activityText(activity: LeadMasterActivity): string {
  return ["In LeadMaster", activity.salesRep, stageLabel(activity.stage)].filter(Boolean).join(" · ");
}

export type ActivityTone = "active" | "won" | "lost";

/** Won and lost are settled; anything else means a rep may be working it now. */
export function activityTone(activity: LeadMasterActivity): ActivityTone {
  if (activity.stage === "WON") return "won";
  if (activity.stage === "LOST") return "lost";
  return "active";
}

export type LeadMasterEvent = {
  event: string;
  field: string;
  old_value: string | null;
  new_value: string | null;
  observed_at: string;
  record_kind: string;
};

const FIELD_LABELS: Record<string, string> = {
  stage: "Stage",
  sales_rep: "Rep",
  disposition: "Status",
  campaign: "Campaign",
  opportunity_status: "Opportunity status",
  opportunity_stage: "Opportunity stage",
  call_attempts: "Call attempts",
  lead_source: "Lead source",
  rep_notes: "Rep notes",
};

function shown(field: string, value: string | null): string {
  const text = value?.trim();
  if (!text) return "none";
  return field === "stage" ? stageLabel(text.toUpperCase()) ?? text : text;
}

/** One line of the LeadMaster timeline, such as "Stage: Lead → Opportunity". */
export function describeLeadMasterEvent(event: LeadMasterEvent): string {
  if (event.event === "first_seen") {
    const [stage, rep] = (event.new_value ?? "").split(" · ");
    const detail = [stageLabel(stage?.trim().toUpperCase() || null), rep?.trim() || null].filter(Boolean).join(", ");
    return `${event.record_kind === "opportunity" ? "Opportunity" : "Record"} in LeadMaster${detail ? `: ${detail}` : ""}`;
  }
  const label = FIELD_LABELS[event.field] ?? event.field;
  // A note replaces the last one; the new text is the news.
  if (event.field === "rep_notes") return `${label}: ${shown(event.field, event.new_value)}`;
  return `${label}: ${shown(event.field, event.old_value)} → ${shown(event.field, event.new_value)}`;
}

/** LeadMaster's change log for one phone number, newest first. Empty on any error. */
export async function loadLeadMasterTimeline(
  supabase: Supabase,
  phone: string | null | undefined,
  limit = 50,
): Promise<LeadMasterEvent[]> {
  const normalized = normalizePhone(phone ?? null);
  if (!normalized) return [];
  const { data, error } = await supabase
    .from("leadmaster_record_events")
    .select("event, field, old_value, new_value, observed_at, record_kind")
    .eq("phone_normalized", normalized)
    .order("observed_at", { ascending: false })
    .limit(limit);
  return error ? [] : (data ?? []);
}
