import Link from "next/link";
import { primaryButtonClasses, secondaryButtonClasses } from "@/components/ui/form";
import { createServerClient } from "@/lib/supabase/server";
import {
  activityFor,
  loadLeadMasterActivity,
  type LeadMasterActivity,
} from "@/modules/access-route/leadmaster-activity";
import { formatWaiting } from "@/modules/dashboard/my-day";
import { LeadMasterMarker } from "./leadmaster-marker";
import { acceptRoofReviewLead } from "./roof-review-actions";

const LEAD_REVIEW_LIMIT = 50;

// One ActiveProspect lead whose roof was drawn automatically and that nobody
// has accepted yet. It is not a Rake lead until someone accepts it.
export type LeadReviewRow = {
  draftId: string;
  name: string | null;
  source: string | null;
  createdAt: string;
  /** Newest LeadMaster record with this lead's phone, if AllSeason already has it. */
  leadMaster: LeadMasterActivity | null;
  roof: {
    id: string;
    address: string;
    squares: number;
    pitchRise: number | null;
    flags: string[];
    reviewed: boolean;
  } | null;
};

type Supabase = Awaited<ReturnType<typeof createServerClient>>;

/** How many auto-drafted ActiveProspect leads are waiting to be accepted. */
export function countLeadsToReview(supabase: Supabase) {
  return supabase
    .from("roof_auto_drafts")
    .select("id", { count: "exact", head: true })
    .eq("status", "drafted")
    .is("accepted_at", null);
}

function flagsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((flag): flag is string => typeof flag === "string") : [];
}

export async function loadLeadReview(supabase: Supabase): Promise<{ rows: LeadReviewRow[]; total: number }> {
  const [{ data: drafts, error }, { count, error: countError }] = await Promise.all([
    supabase
      .from("roof_auto_drafts")
      .select(
        "id, created_at, leadconduit_event_id, roof_measurements(id, address, squares, predominant_pitch_rise, review_flags, reviewed_at)",
      )
      .eq("status", "drafted")
      .is("accepted_at", null)
      .order("created_at", { ascending: false })
      .limit(LEAD_REVIEW_LIMIT),
    countLeadsToReview(supabase),
  ]);
  if (error || countError) throw new Error("Failed to load leads to review");

  const eventIds = (drafts ?? []).flatMap((draft) => (draft.leadconduit_event_id ? [draft.leadconduit_event_id] : []));
  const { data: events, error: eventsError } = eventIds.length
    ? await supabase.from("leadconduit_events").select("id, lead_name, source_name, phone_normalized").in("id", eventIds)
    : { data: [], error: null };
  if (eventsError) throw new Error("Failed to load leads to review");
  const eventById = new Map((events ?? []).map((event) => [event.id, event]));
  const leadMaster = await loadLeadMasterActivity(supabase, (events ?? []).map((event) => event.phone_normalized));

  const rows = (drafts ?? []).map((draft): LeadReviewRow => {
    const event = draft.leadconduit_event_id ? eventById.get(draft.leadconduit_event_id) : undefined;
    const roof = Array.isArray(draft.roof_measurements) ? draft.roof_measurements[0] : draft.roof_measurements;
    return {
      draftId: draft.id,
      name: event?.lead_name?.trim() || null,
      source: event?.source_name ?? null,
      createdAt: draft.created_at,
      leadMaster: activityFor(leadMaster, event?.phone_normalized),
      roof: roof
        ? {
            id: roof.id,
            address: roof.address,
            squares: Number(roof.squares),
            pitchRise: roof.predominant_pitch_rise,
            flags: flagsOf(roof.review_flags),
            reviewed: roof.reviewed_at !== null,
          }
        : null,
    };
  });
  return { rows, total: count ?? 0 };
}

const NOTICES: Record<string, string> = {
  accepted: "Accepted. It's a Rake lead now and shows in Respond now.",
  linked: "Accepted. That phone number was already a Rake lead, so the roof is linked to it.",
  missing_contact: "That lead no longer has the contact details a Rake lead needs.",
  duplicate_phone: "More than one Rake lead has that phone number, so it wasn't accepted. Merge those leads first.",
  failed: "That lead couldn't be accepted. Try again.",
};

export function LeadReviewList({
  rows,
  total,
  now,
  notice,
}: {
  rows: LeadReviewRow[];
  total: number;
  now: Date;
  notice?: string | null;
}) {
  const noticeText = notice ? NOTICES[notice] ?? null : null;
  return (
    <section aria-labelledby="lead-review" className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3 px-1">
        <h2 id="lead-review" className="text-[17px] font-semibold tracking-tight text-ink">
          ActiveProspect leads to review{" "}
          <span className="text-[13px] font-normal text-ink-subtle">
            {total > rows.length ? `newest ${rows.length} of ${total.toLocaleString()}` : `${total} waiting`}
          </span>
        </h2>
      </div>
      <p className="px-1 text-[13px] text-ink-subtle">
        Each roof was drawn automatically. Check the roof, then accept the ones worth working; only accepted leads become Rake
        leads.
      </p>
      {noticeText ? (
        <p role="status" className="rounded-xl bg-info-bg px-4 py-2 text-[13px] text-info">
          {noticeText}
        </p>
      ) : null}
      <ul className="overflow-hidden rounded-2xl bg-surface shadow-card">
        {rows.map((row) => {
          const roof = row.roof;
          const pitch = roof?.pitchRise == null ? null : `${roof.pitchRise}/12`;
          const accept = acceptRoofReviewLead.bind(null, row.draftId);
          return (
            <li key={row.draftId} className="flex items-center gap-3 border-b border-border px-4 py-3 last:border-b-0">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-ink">{row.name ?? "Name not given"}</p>
                <p className="truncate text-xs text-ink-subtle">
                  {roof ? roof.address : "Roof not available"}
                  {row.source ? ` · ${row.source}` : ""}
                </p>
                {roof ? (
                  <p className="truncate text-xs text-ink-subtle">
                    {roof.squares.toFixed(1)} sq{pitch ? ` · ${pitch}` : ""}
                    {roof.reviewed ? " · roof checked" : roof.flags.length > 0 ? ` · ${roof.flags[0]}` : ""}
                  </p>
                ) : null}
                <LeadMasterMarker activity={row.leadMaster} />
              </div>
              {roof && !roof.reviewed && roof.flags.length > 0 ? (
                <span className="hidden shrink-0 rounded-full bg-warning-bg px-2 py-0.5 text-xs font-medium text-warning sm:inline">
                  {roof.flags.length} to check
                </span>
              ) : null}
              <span className="shrink-0 text-xs text-ink-subtle">{formatWaiting(row.createdAt, now)}</span>
              {roof ? (
                <Link
                  href={`/roof-measure?m=${roof.id}`}
                  aria-label={`Roof for ${row.name ?? roof.address}`}
                  className={`${secondaryButtonClasses} shrink-0`}
                >
                  Roof
                </Link>
              ) : null}
              <form action={accept} className="shrink-0">
                <button type="submit" aria-label={`Accept ${row.name ?? "lead"}`} className={primaryButtonClasses}>
                  Accept
                </button>
              </form>
            </li>
          );
        })}
        {rows.length === 0 ? (
          <li className="px-4 py-6 text-center text-[13px] text-ink-subtle">No ActiveProspect leads waiting for review.</li>
        ) : null}
      </ul>
    </section>
  );
}
