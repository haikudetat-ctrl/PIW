import Link from "next/link";
import { notFound } from "next/navigation";
import { createServerClient } from "@/lib/supabase/server";
import {
  activityFor,
  describeLeadMasterEvent,
  loadLeadMasterActivity,
  loadLeadMasterTimeline,
} from "@/modules/access-route/leadmaster-activity";
import { buildActivityTimeline } from "@/modules/leads/activity-timeline";
import { LeadMasterMarker } from "../../leadmaster-marker";
import { Conversation } from "./conversation";
import { loadConversation } from "./conversation-data";
import { InteractionList } from "./interaction-list";
import { ParcelMap, type ParcelMapCandidate } from "./parcel-map";
import { ProposalsCard } from "./proposals/proposals-card";
import { ConsultationCard, type LeadConsultation } from "./consultation-card";
import { TaskList } from "./task-list";
import { Card } from "@/components/ui/card";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { primaryButtonClasses, secondaryButtonClasses } from "@/components/ui/form";
import { Icon } from "@/components/ui/icons";
import { formatCurrency, formatDateTime, formatSource, humanize, sentenceCase } from "@/lib/format";

const RESOLUTION_TONE: Record<string, BadgeTone> = {
  resolved: "success",
  unresolved: "neutral",
  review_required: "warning",
  duplicate: "info",
  unsupported: "danger",
};

function EvidenceItem({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border py-2 last:border-b-0">
      <dt className="shrink-0 text-[13px] text-ink-muted">{label}</dt>
      <dd className="min-w-0 text-right text-[13px] font-medium break-words text-ink">{value ?? "—"}</dd>
    </div>
  );
}

function EvidenceHeading({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <h3 id={id} className="text-[13px] font-semibold text-ink">
      {children}
    </h3>
  );
}

export default async function LeadWorkspacePage({
  params,
}: {
  params: Promise<{ leadId: string }>;
}) {
  const { leadId } = await params;
  const supabase = await createServerClient();
  const { data: lead, error: leadError } = await supabase
    .from("leads")
    .select(
      "id, company_id, name, phone, email, submitted_address, notes, stage, property_id, properties(canonical_address, resolution_status)",
    )
    .eq("id", leadId)
    .maybeSingle();

  if (leadError) throw new Error("Failed to load lead workspace");
  if (!lead) notFound();

  const companyId = lead.company_id;
  const propertyId = lead.property_id;
  // Video consultations load on their own so a slow or failed read never blocks the workspace.
  const [{ data: consultationRows }, { data: bookingSettings }] = await Promise.all([
    supabase
      .from("appointments")
      .select("id, status, scheduled_at, meeting_url, calendar_sync_status, rep_id, customer_notes")
      .eq("company_id", companyId)
      .eq("lead_id", leadId)
      .eq("meeting_type", "virtual")
      .order("scheduled_at", { ascending: false })
      .limit(5),
    supabase.from("booking_settings").select("is_enabled, timezone").eq("company_id", companyId).maybeSingle(),
  ]);
  const noProperty = Promise.resolve({ data: null, error: null });
  const [
    { data: stageHistory, error: stageHistoryError },
    { data: interactions, error: interactionsError },
    { data: tasks, error: tasksError },
    { data: address, error: addressError },
    { data: parcel, error: parcelError },
    { data: structure, error: structureError },
    { data: estimate, error: estimateError },
    { data: deliveries, error: deliveriesError },
    { data: proposals, error: proposalsError },
  ] = await Promise.all([
    supabase
      .from("lead_stage_history")
      .select("changed_at, from_stage, to_stage")
      .eq("company_id", companyId)
      .eq("lead_id", leadId),
    supabase
      .from("interactions")
      .select("id, occurred_at, type, summary")
      .eq("company_id", companyId)
      .eq("lead_id", leadId),
    supabase
      .from("tasks")
      .select("id, title, due_at, status, queue_bucket")
      .eq("company_id", companyId)
      .eq("lead_id", leadId)
      .order("created_at"),
    propertyId
      ? supabase
          .from("property_addresses")
          .select(
            "canonical_address, submitted_address, match_method, confidence, municipality, county, state_code, zip, latitude, longitude, created_at",
          )
          .eq("company_id", companyId)
          .eq("property_id", propertyId)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle()
      : noProperty,
    propertyId
      ? supabase
          .from("parcels")
          .select(
            "id, block, lot, qualifier, pams_pin, municipality_name, county, property_class, acreage, year_built, land_value_cents, improvement_value_cents, net_value_cents, street_address, building_description, dwelling_units, geometry, created_at",
          )
          .eq("company_id", companyId)
          .eq("property_id", propertyId)
          .eq("is_primary", true)
          .maybeSingle()
      : noProperty,
    propertyId
      ? supabase
          .from("structures")
          .select("source, footprint_geometry, created_at")
          .eq("company_id", companyId)
          .eq("property_id", propertyId)
          .eq("is_primary", true)
          .maybeSingle()
      : noProperty,
    supabase
      .from("roof_estimates")
      .select("status, total_roof_sqft, roof_squares, range_low_cents, range_high_cents, pricing_version, failure_reason, updated_at")
      .eq("company_id", companyId)
      .eq("lead_id", leadId)
      .maybeSingle(),
    supabase
      .from("estimate_deliveries")
      .select("channel, destination, status, sent_at, failure_reason")
      .eq("company_id", companyId)
      .eq("lead_id", leadId)
      .order("channel"),
    supabase
      .from("proposals")
      .select("id, version, status, roof_squares, recommended_tier, sent_at, updated_at")
      .eq("company_id", companyId)
      .eq("lead_id", leadId)
      .order("version", { ascending: false }),
  ]);

  if (stageHistoryError || interactionsError || tasksError || proposalsError) {
    throw new Error("Failed to load lead workspace");
  }
  if (addressError || parcelError || structureError || estimateError || deliveriesError) {
    throw new Error("Failed to load property profile");
  }

  const conversation = await loadConversation(supabase, { id: lead.id, name: lead.name, company_id: companyId });

  // AllSeason's LeadMaster CRM, matched by phone. Loaded on its own so a failed read shows nothing instead of blocking the lead.
  const [leadMasterNow, leadMasterTimeline] = await Promise.all([
    loadLeadMasterActivity(supabase, [lead.phone]).then((activity) => activityFor(activity, lead.phone)).catch(() => null),
    loadLeadMasterTimeline(supabase, lead.phone).catch(() => []),
  ]);

  const timeline = buildActivityTimeline(stageHistory ?? [], interactions ?? []);
  const mapCandidates: ParcelMapCandidate[] = [];
  if (parcel?.geometry) {
    mapCandidates.push({
      geometry: parcel.geometry,
      label: "Parcel boundary",
    });
  }
  if (structure?.footprint_geometry) {
    mapCandidates.push({
      geometry: structure.footprint_geometry,
      label: "Structure footprint",
    });
  }
  if (
    address &&
    typeof address.latitude === "number" &&
    typeof address.longitude === "number"
  ) {
    mapCandidates.push({
      geometry: null,
      label: address.canonical_address ?? address.submitted_address,
      latitude: address.latitude,
      longitude: address.longitude,
    });
  }

  const resolutionStatus = lead.properties?.resolution_status ?? "unresolved";

  return (
    <main className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
      <div className="flex min-w-0 flex-col gap-5">
        <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-[13px]">
          <Link href="/pipeline" className="text-tint hover:underline">Pipeline</Link>
          <Icon name="chevronRight" size={14} className="text-ink-subtle" />
          <span className="text-ink-muted">{lead.name}</span>
        </nav>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-medium text-ink-subtle">Lead workspace</p>
            <div className="mt-0.5 flex flex-wrap items-center gap-3">
              <h1 className="text-[28px] font-bold tracking-tight text-ink">{lead.name}</h1>
              <Badge tone="info">Stage: {humanize(lead.stage)}</Badge>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-[13px] text-ink-muted">
              <a href={`tel:${lead.phone}`} className="inline-flex items-center gap-1.5 hover:text-ink">
                <Icon name="phone" size={14} className="text-ink-subtle" />
                {lead.phone}
              </a>
              <a href={`mailto:${lead.email}`} className="inline-flex items-center gap-1.5 hover:text-ink">
                <Icon name="mail" size={14} className="text-ink-subtle" />
                {lead.email}
              </a>
              <span className="inline-flex items-center gap-1.5">
                <Icon name="route" size={14} className="text-ink-subtle" />
                {lead.submitted_address}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <a href="#conversation" className={secondaryButtonClasses}>
              <Icon name="mail" size={14} />
              Text
            </a>
            <Link href={`/leads/${lead.id}/dialer`} className={primaryButtonClasses}>
              <Icon name="phone" size={14} />
              Open Context Dialer
            </Link>
          </div>
        </div>

        {estimate ? (
          <Card
            title="Preliminary roof estimate"
            ariaLabel="Preliminary roof estimate"
            right={
              <Badge tone={estimate.status === "ready" ? "success" : estimate.status === "pending" ? "info" : "warning"}>
                {humanize(estimate.status)}
              </Badge>
            }
          >
            {estimate.status === "ready" ? (
              <>
                <p className="text-[32px] leading-tight font-semibold tracking-tight text-ink">
                  {formatCurrency(estimate.range_low_cents)}–{formatCurrency(estimate.range_high_cents)}
                </p>
                <p className="mt-1 text-sm text-ink-muted">
                  {Number(estimate.roof_squares).toFixed(1)} roofing squares · {Math.round(Number(estimate.total_roof_sqft)).toLocaleString()} sq ft · NJ average pricing
                </p>
              </>
            ) : (
              <p className="text-sm text-ink-muted">
                {estimate.failure_reason ?? "Google roof measurement is still processing."}
              </p>
            )}
            <dl className="mt-4 grid gap-x-6 border-t border-border pt-2 sm:grid-cols-2">
              {(deliveries ?? []).map((delivery) => (
                  <EvidenceItem
                    key={delivery.channel}
                  label={`${delivery.channel} delivery`}
                  value={
                    <span>
                      {humanize(delivery.status)} · {delivery.destination}
                      {delivery.sent_at ? ` · ${formatDateTime(delivery.sent_at)}` : ""}
                      {delivery.failure_reason ? ` · ${delivery.failure_reason}` : ""}
                    </span>
                  }
                />
              ))}
            </dl>
            <p role="note" className="mt-4 text-xs text-ink-subtle">
              Preliminary range only. Confirm measurements, materials, access, decking, and permits before quoting.
            </p>
          </Card>
        ) : null}

        <Conversation leadId={leadId} {...conversation} />

        <ProposalsCard
          leadId={leadId}
          proposals={proposals ?? []}
          needsSquares={estimate?.status !== "ready"}
        />

        <ConsultationCard
          leadId={leadId}
          consultations={(consultationRows ?? []) as LeadConsultation[]}
          timezone={bookingSettings?.timezone ?? "America/New_York"}
          bookingEnabled={Boolean(bookingSettings?.is_enabled)}
        />

        <Card
          title="Property profile"
          ariaLabel="Property profile"
          right={<Badge tone={RESOLUTION_TONE[resolutionStatus]}>{humanize(resolutionStatus)}</Badge>}
        >
          <p className="text-sm text-ink-muted">
            {lead.properties?.canonical_address ?? lead.submitted_address}
          </p>

          <div className="mt-4 grid gap-6 lg:grid-cols-3">
            <section aria-labelledby="address-evidence-heading">
              <EvidenceHeading id="address-evidence-heading">Address evidence</EvidenceHeading>
              {address ? (
                <dl className="mt-2">
                  <EvidenceItem label="Validated address" value={address.canonical_address} />
                  <EvidenceItem label="Match method" value={sentenceCase(address.match_method)} />
                  <EvidenceItem label="Confidence" value={`${address.confidence}%`} />
                  <EvidenceItem label="Municipality" value={address.municipality} />
                  <EvidenceItem label="County" value={address.county} />
                  <EvidenceItem
                    label="State / ZIP"
                    value={[address.state_code, address.zip].filter(Boolean).join(" ")}
                  />
                  <EvidenceItem
                    label="Observed"
                    value={
                      <time dateTime={address.created_at}>
                        {formatDateTime(address.created_at)}
                      </time>
                    }
                  />
                </dl>
              ) : (
                <p className="mt-3 text-sm text-ink-subtle">
                  Address validation evidence is not yet available.
                </p>
              )}
            </section>

            <section aria-labelledby="parcel-evidence-heading">
              <EvidenceHeading id="parcel-evidence-heading">Parcel evidence</EvidenceHeading>
              {parcel ? (
                <>
                  <p className="mt-3 text-sm font-medium text-ink">
                    Block {parcel.block} · Lot {parcel.lot}
                  </p>
                  <dl className="mt-2">
                    <EvidenceItem label="Qualifier" value={parcel.qualifier} />
                    <EvidenceItem label="PAMS PIN" value={parcel.pams_pin} />
                    <EvidenceItem label="Municipality" value={parcel.municipality_name} />
                    <EvidenceItem label="County" value={parcel.county} />
                    <EvidenceItem label="Property class" value={parcel.property_class} />
                    <EvidenceItem label="Acreage" value={parcel.acreage} />
                    <EvidenceItem label="Year built" value={parcel.year_built} />
                    <EvidenceItem label="Land value" value={formatCurrency(parcel.land_value_cents)} />
                    <EvidenceItem
                      label="Improvement value"
                      value={formatCurrency(parcel.improvement_value_cents)}
                    />
                    <EvidenceItem label="Net value" value={formatCurrency(parcel.net_value_cents)} />
                    <EvidenceItem label="Building" value={parcel.building_description} />
                    <EvidenceItem label="Units" value={parcel.dwelling_units} />
                    <EvidenceItem
                      label="Observed"
                      value={
                        <time dateTime={parcel.created_at}>
                          {formatDateTime(parcel.created_at)}
                        </time>
                      }
                    />
                  </dl>
                </>
              ) : (
                <p className="mt-3 text-sm text-ink-subtle">
                  Parcel details are not yet available.
                </p>
              )}
            </section>

            <section aria-labelledby="structure-evidence-heading">
              <EvidenceHeading id="structure-evidence-heading">Structure evidence</EvidenceHeading>
              {structure ? (
                <dl className="mt-2">
                  <EvidenceItem label="Source" value={formatSource(structure.source)} />
                  <EvidenceItem
                    label="Observed"
                    value={
                      <time dateTime={structure.created_at}>
                        {formatDateTime(structure.created_at)}
                      </time>
                    }
                  />
                </dl>
              ) : (
                <p className="mt-3 text-sm text-ink-subtle">
                  Structure details are not yet available.
                </p>
              )}
            </section>
          </div>

          {mapCandidates.length > 0 ? (
            <section aria-labelledby="property-map-heading" className="mt-6 border-t border-border pt-5">
              <EvidenceHeading id="property-map-heading">Property map</EvidenceHeading>
              <div className="mt-3">
                <ParcelMap candidates={mapCandidates} />
              </div>
            </section>
          ) : null}
          {parcel ? (
            <p role="note" className="mt-3 text-xs text-ink-subtle">
              Parcel geometry and public-record data are analytical aids and are not a legal
              survey, appraisal, or title report.
            </p>
          ) : null}
        </Card>

        {lead.notes ? (
          <Card title="Notes" ariaLabel="Notes">
            <p className="text-sm text-ink">{lead.notes}</p>
          </Card>
        ) : null}

      </div>

      <aside aria-label="Lead activity" className="flex min-w-0 flex-col gap-5 xl:sticky xl:top-6">
        <TaskList leadId={leadId} tasks={tasks ?? []} />
        <InteractionList leadId={leadId} interactions={interactions ?? []} />
        <Card title="Activity" ariaLabel="Activity">
          {timeline.length > 0 ? (
            <ul className="flex flex-col">
              {timeline.map((item, index) => (
                <li key={index} className="flex gap-2.5 py-1.5 text-[13px] text-ink">
                  <span
                    aria-hidden
                    className={`mt-1.5 size-[7px] shrink-0 rounded-full ${item.kind === "stage_change" ? "bg-tint" : "bg-ink-subtle"}`}
                  />
                  <span>
                    {item.kind === "stage_change"
                      ? `${item.fromStage ? humanize(item.fromStage) : "—"} → ${humanize(item.toStage)}`
                      : `${humanize(item.interactionType)}: ${item.summary}`}{" "}
                    <span className="text-ink-subtle">({formatDateTime(item.occurredAt)})</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ink-subtle">No activity has been recorded.</p>
          )}
        </Card>
        {leadMasterNow || leadMasterTimeline.length > 0 ? (
          <Card title="LeadMaster" ariaLabel="LeadMaster">
            <LeadMasterMarker activity={leadMasterNow} />
            <ul className="mt-2 flex flex-col">
              {leadMasterTimeline.map((event, index) => (
                <li key={index} className="flex gap-2.5 py-1.5 text-[13px] text-ink">
                  <span aria-hidden className="mt-1.5 size-[7px] shrink-0 rounded-full bg-ink-subtle" />
                  <span>
                    {describeLeadMasterEvent(event)}{" "}
                    <span className="text-ink-subtle">({formatDateTime(event.observed_at)})</span>
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-ink-subtle">
              Changes Rake has seen in LeadMaster since syncing began. Earlier history needs LeadMaster&apos;s API.
            </p>
          </Card>
        ) : null}
      </aside>
    </main>
  );
}
