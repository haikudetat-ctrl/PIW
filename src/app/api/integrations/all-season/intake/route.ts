import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createEventEnvelope } from "@/domain/events";
import { inngest } from "@/inngest/client";
import {
  parseServerEnv,
  resolveAdAttributionSecret,
  resolveMetaTrackingConfiguration,
} from "@/lib/env/server";
import { createServiceClient } from "@/lib/supabase/service";
import { enqueueAndPublishEvent } from "@/modules/events/enqueue-and-publish-event";
import { SupabaseOutboxRepository } from "@/modules/events/supabase-outbox-repository";
import { acceptAllSeasonIntake } from "@/modules/leads/accept-all-season-intake";
import {resolveWebLeadConduitUrls} from "@/modules/leads/lead-distribution-clients";
import { allSeasonSecretsMatch } from "@/modules/leads/all-season-intake-secret";
import { fetchGooglePlaceDetails } from "@/modules/providers/adapters/google-places";
import {type VerifiedConsent} from "@/modules/privacy/consent";
import {
  requestHasGlobalPrivacyControl,
  resolveCurrentVerifiedConsent,
} from "@/modules/privacy/current-consent";
import {SupabasePrivacyConsentRepository} from "@/modules/privacy/consent-repository";
import { SupabaseMetaRepository, type ReservedMetaEvent } from "@/modules/marketing/meta-repository";
import {
  buildLeadAdAttribution,
  recordLeadAdAttribution,
} from "@/modules/marketing/google-ads/attribution";

const nullableAttribution = z.string().trim().max(500).nullable();
// TrustedForm consent certificate from the website form. LeadConduit claims it;
// without one its TrustedForm step rejects the lead. Optional, and a malformed
// value is dropped, never rejected, so a lead is never lost over it.
const trustedFormCertUrl = z
  .string()
  .trim()
  .regex(/^https:\/\/cert\.trustedform\.com\/[A-Za-z0-9]{20,64}$/)
  .nullable()
  .optional()
  .catch(null);

export const allSeasonIntakeSchema = z.object({
  submission_id: z.uuid(),
  name: z.string().trim().min(1).max(160),
  email: z.email(),
  phone: z.string().trim().min(7).max(40),
  address: z.string().trim().min(5).max(500),
  google_place_id: z.string().trim().min(1).max(500).optional(),
  project_interest: z.enum(["roofing", "solar", "both"]),
  consent_to_contact: z.literal(true),
  consent_to_process_property: z.literal(true),
  source: z.literal("all-season-website"),
  submittedAt: z.iso.datetime(),
  attribution: z.object({
    fbclid: nullableAttribution,
    fbp: nullableAttribution,
    fbc: nullableAttribution,
  }),
  // Signed first-party attribution (Google click IDs, UTMs, ValueTrack) the
  // website minted on landing. PIW re-verifies it; an unsigned or tampered
  // token is ignored, never rejected, so a lead is never lost over it.
  ad_attribution_token: z.string().trim().min(1).max(4_000).nullable().optional().catch(null),
  trustedform_cert_url: trustedFormCertUrl,
});

export type AllSeasonIntake = z.infer<typeof allSeasonIntakeSchema>;

type IntakeDependencies = {
  expectedSecret: string;
  companyId?: string;
  metaTrackingEnabled?: boolean;
  accept: (payload: AllSeasonIntake) => Promise<{ leadId: string; duplicate: boolean }>;
  normalizeAddress?: (input: {
    submittedAddress: string;
    googlePlaceId: string;
  }) => Promise<string>;
  verifyAdvertisingConsent?: (request: NextRequest) => Promise<VerifiedConsent | null>;
  recordConsent?: (input: {
    leadId: string;
    companyId: string;
    consent: VerifiedConsent;
    occurredAt: string;
  }) => Promise<void>;
  reserveQualifiedLead?: (input: {
    leadId: string;
    companyId: string;
    consentId: string;
    occurredAt: string;
  }) => Promise<ReservedMetaEvent | null>;
  requestDelivery?: (deliveryId: string) => Promise<void>;
  /**
   * Stores the TrustedForm certificate on the lead before its LeadConduit
   * delivery is sent, so the delivery carries trustedform_cert_url. Best
   * effort: a failure is reported and the lead still goes out.
   */
  recordTrustedFormCertificate?: (input: {leadId: string; certificateUrl: string}) => Promise<void>;
  // Website leads routed to ActiveProspect. Best effort: the five-minute
  // distribution sweeper still picks up anything this misses.
  requestWebLeadDistribution?: (leadId: string) => Promise<void>;
  /**
   * Records the lead's ad attribution (lead_ad_attribution). Best effort: the
   * lead is already saved, so a failure here is reported and never turns the
   * response into an error.
   */
  recordAdAttribution?: (input: {leadId: string; payload: AllSeasonIntake}) => Promise<void>;
  reportError?: (error: unknown) => void;
};

async function recordAdAttributionAfterAcceptance(
  leadId: string,
  payload: AllSeasonIntake,
  dependencies: IntakeDependencies,
) {
  if (!dependencies.recordAdAttribution) return;
  try {
    await dependencies.recordAdAttribution({leadId, payload});
  } catch (error) {
    (dependencies.reportError ?? console.error)(error);
  }
}

async function recordTrustedFormCertificateAfterAcceptance(
  leadId: string,
  payload: AllSeasonIntake,
  dependencies: IntakeDependencies,
) {
  if (!payload.trustedform_cert_url || !dependencies.recordTrustedFormCertificate) return;
  try {
    await dependencies.recordTrustedFormCertificate({
      leadId,
      certificateUrl: payload.trustedform_cert_url,
    });
  } catch (error) {
    (dependencies.reportError ?? console.error)(error);
  }
}

async function requestWebLeadDistributionAfterAcceptance(
  leadId: string,
  dependencies: IntakeDependencies,
) {
  if (!dependencies.requestWebLeadDistribution) return;
  try {
    await dependencies.requestWebLeadDistribution(leadId);
  } catch (error) {
    (dependencies.reportError ?? console.error)(error);
  }
}

async function reserveMetaLeadAfterAcceptance({
  request,
  accepted,
  dependencies,
}: {
  request: NextRequest;
  accepted: {leadId: string; duplicate: boolean};
  dependencies: IntakeDependencies;
}) {
  if (
    !dependencies.metaTrackingEnabled
    || !dependencies.companyId
    || !dependencies.verifyAdvertisingConsent
    || !dependencies.recordConsent
    || !dependencies.reserveQualifiedLead
  ) return null;

  try {
    const consent = await dependencies.verifyAdvertisingConsent(request);
    if (!consent) return null;

    const occurredAt = new Date().toISOString();
    await dependencies.recordConsent({
      leadId: accepted.leadId,
      companyId: dependencies.companyId,
      consent,
      occurredAt,
    });
    if (!consent.preferences.advertising) return null;

    const reserved = await dependencies.reserveQualifiedLead({
      leadId: accepted.leadId,
      companyId: dependencies.companyId,
      consentId: consent.consentId,
      occurredAt,
    });
    if (!reserved) return null;

    try {
      await dependencies.requestDelivery?.(reserved.deliveryId);
    } catch (error) {
      (dependencies.reportError ?? console.error)(error);
    }
    return reserved.envelope;
  } catch (error) {
    (dependencies.reportError ?? console.error)(error);
    return null;
  }
}

export async function handleAllSeasonIntakeRequest(
  request: NextRequest,
  dependencies: IntakeDependencies,
) {
  const providedSecret = request.headers.get("x-all-season-intake-secret") ?? "";
  if (!allSeasonSecretsMatch(providedSecret, dependencies.expectedSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = allSeasonIntakeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid lead submission" }, { status: 400 });
  }

  try {
    let payload = parsed.data;
    if (payload.google_place_id && dependencies.normalizeAddress) {
      const canonicalAddress = await dependencies.normalizeAddress({
        submittedAddress: payload.address,
        googlePlaceId: payload.google_place_id,
      });
      payload = { ...payload, address: canonicalAddress };
    }
    const accepted = await dependencies.accept(payload);
    await recordTrustedFormCertificateAfterAcceptance(accepted.leadId, payload, dependencies);
    await requestWebLeadDistributionAfterAcceptance(accepted.leadId, dependencies);
    await recordAdAttributionAfterAcceptance(accepted.leadId, payload, dependencies);
    const metaEvent = await reserveMetaLeadAfterAcceptance({
      request,
      accepted,
      dependencies,
    });
    return NextResponse.json({ accepted: true, ...accepted, metaEvent }, { status: 202 });
  } catch (error) {
    (dependencies.reportError ?? console.error)(error);
    return NextResponse.json({ error: "Lead intake is temporarily unavailable" }, { status: 503 });
  }
}

export async function POST(request: NextRequest) {
  const environment = parseServerEnv(process.env);
  if (!environment.ALL_SEASON_INTAKE_SHARED_SECRET || !environment.ALL_SEASON_INTAKE_COMPANY_ID) {
    return NextResponse.json({ error: "All Season intake is not configured" }, { status: 503 });
  }

  const companyId = environment.ALL_SEASON_INTAKE_COMPANY_ID;
  const routeWebsiteLead = request.nextUrl.searchParams.get("distribution") === "allseason-web";
  if (routeWebsiteLead && (
    !environment.INTEGRATIONS_LEADCONDUIT_SUBMISSION_ENABLED
    || environment.ACCESS_ROUTE_COMPANY_ID !== companyId
    || !resolveWebLeadConduitUrls()
  )) {
    return NextResponse.json({ error: "Website lead routing is not configured" }, { status: 503 });
  }
  const submitLeadRpc = routeWebsiteLead ? "submit_all_season_web_lead" : "submit_all_season_lead";
  const tracking = resolveMetaTrackingConfiguration(environment);
  const service = createServiceClient();
  const forwardedFor = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
  const userAgent = request.headers.get("user-agent") ?? "";
  const metaRepository = new SupabaseMetaRepository(service as never);
  const privacyRepository = new SupabasePrivacyConsentRepository(service as never);

  return handleAllSeasonIntakeRequest(request, {
    expectedSecret: environment.ALL_SEASON_INTAKE_SHARED_SECRET,
    companyId,
    metaTrackingEnabled: Boolean(tracking),
    verifyAdvertisingConsent: async (incoming) =>
      resolveCurrentVerifiedConsent({
        consentToken: incoming.headers.get("x-piw-privacy-consent") ?? undefined,
        signingSecret: environment.PRIVACY_CONSENT_SIGNING_SECRET ?? "",
        gpcDetected: requestHasGlobalPrivacyControl(incoming.headers),
        now: () => new Date(),
        repository: privacyRepository,
      }),
    recordConsent: async ({leadId, companyId: consentCompanyId, consent, occurredAt}) => {
      const {error} = await service.rpc("record_privacy_consent", {
        p_evidence_id: crypto.randomUUID(),
        p_consent_id: consent.consentId,
        p_company_id: consentCompanyId,
        p_lead_id: leadId,
        p_policy_version: consent.policyVersion,
        p_analytics_granted: consent.preferences.analytics,
        p_advertising_granted: consent.preferences.advertising,
        p_gpc_detected: consent.gpcDetected,
        p_source: consent.gpcDetected ? "gpc" : "preferences",
        p_request_ip: forwardedFor,
        p_user_agent: userAgent,
        p_occurred_at: occurredAt,
      });
      if (error) throw new Error("Failed to record privacy consent evidence");
    },
    reserveQualifiedLead: (input) => metaRepository.reserveQualifiedLead(input),
    requestDelivery: async (deliveryId) => {
      await inngest.send({
        name: "marketing/meta.delivery.requested",
        data: {deliveryId},
      });
    },
    // First write wins, so a duplicate submission keeps the lead's original
    // attribution. Without a verified token the row records channel credit
    // only (fbclid) and never a Google click ID.
    recordAdAttribution: async ({leadId, payload}) => {
      await recordLeadAdAttribution(service as never, buildLeadAdAttribution({
        companyId,
        leadId,
        token: payload.ad_attribution_token,
        secret: resolveAdAttributionSecret(environment),
        legacy: {
          utm_source: null,
          utm_medium: null,
          utm_campaign: null,
          utm_term: null,
          utm_content: null,
          fbclid: payload.attribution.fbclid,
          fbp: payload.attribution.fbp,
          fbc: payload.attribution.fbc,
        },
        submittedAt: payload.submittedAt,
        now: new Date(),
      }));
    },
    recordTrustedFormCertificate: async ({leadId, certificateUrl}) => {
      // Never overwrite a certificate already on the lead (a resubmission).
      const {error} = await service
        .from("leads")
        .update({trustedform_url: certificateUrl})
        .eq("company_id", companyId)
        .eq("id", leadId)
        .is("trustedform_url", null);
      if (error) throw new Error("Failed to record TrustedForm certificate");
    },
    requestWebLeadDistribution: routeWebsiteLead
      ? async (leadId) => {
          // submit_all_season_web_lead writes the LeadConduit delivery row and
          // the leads trigger writes the internal email row, but neither sends
          // an event, so without this the lead waits for the next sweep. A
          // duplicate submission finds its deliveries already claimed or sent
          // and skips.
          const {data, error} = await service
            .from("lead_distribution_deliveries")
            .select("id, destination")
            .eq("company_id", companyId)
            .eq("lead_id", leadId)
            .in("destination", ["activeprospect_web", "internal_email"])
            // Pending only: a retryable failure keeps the sweeper's backoff.
            .eq("status", "pending");
          if (error) throw new Error("Failed to load website lead delivery");
          const deliveries = (data ?? []).filter(
            (row): row is {id: string; destination: "activeprospect_web" | "internal_email"} =>
              row.destination === "activeprospect_web" || row.destination === "internal_email",
          );
          if (!deliveries.length) return;
          await inngest.send(deliveries.map((delivery) => ({
            name: "lead/distribution.delivery.requested" as const,
            data: {deliveryId: delivery.id, destination: delivery.destination},
          })));
        }
      : undefined,
    normalizeAddress: async ({ submittedAddress, googlePlaceId }) => {
      const normalized = await fetchGooglePlaceDetails({
        submittedAddress,
        googlePlaceId,
        apiKey: environment.GOOGLE_MAPS_API_KEY,
      });
      if (
        !normalized.canonicalAddress ||
        normalized.stateCode !== "NJ" ||
        normalized.matchMethod !== "exact_single_match"
      ) {
        throw new Error("Selected project address is not a precise New Jersey address");
      }
      return normalized.canonicalAddress;
    },
    accept: (payload) =>
      acceptAllSeasonIntake(
        {
          submissionId: payload.submission_id,
          name: payload.name,
          email: payload.email,
          phone: payload.phone,
          submittedAddress: payload.address,
          googlePlaceId: payload.google_place_id,
          serviceRequested: payload.project_interest,
          submittedAt: payload.submittedAt,
          attribution: payload.attribution,
        },
        {
          createLeadRecords: async (lead) => {
            const { data, error } = await service.rpc(submitLeadRpc, {
              p_company_id: companyId,
              p_submission_id: lead.externalLeadId,
              p_name: lead.name,
              p_phone: lead.phone,
              p_email: lead.email,
              p_submitted_address: lead.submittedAddress,
              p_google_place_id: lead.googlePlaceId ?? "",
              p_service_requested: lead.serviceRequested,
              p_submitted_at: lead.submittedAt,
              p_attribution: lead.attribution,
              p_disclosure_version: lead.disclosureVersion,
              p_ip_address: forwardedFor,
              p_user_agent: userAgent,
              p_pipeline_version: 2,
              p_phone_e164: lead.phoneE164 ?? "",
              p_email_normalized: lead.emailNormalized,
            });
            if (error) {
              console.error("All Season Supabase RPC failed", {
                supabaseHost: new URL(environment.NEXT_PUBLIC_SUPABASE_URL).host,
                code: error.code,
                message: error.message,
                details: error.details,
                hint: error.hint,
              });
              throw new Error("Failed to create All Season lead");
            }
            if (!data?.[0]) throw new Error("All Season lead RPC returned no rows");
            return {
              leadId: data[0].lead_id,
              propertyId: data[0].property_id,
              pipelineRunId: data[0].pipeline_run_id,
              duplicate: data[0].is_duplicate,
            };
          },
          enqueueLeadSubmitted: async (lead) => {
            const event = createEventEnvelope({
              name: "crm/lead.submitted",
              correlationId: lead.correlationId,
              pipelineRunId: lead.pipelineRunId,
              leadId: lead.leadId,
              propertyId: lead.propertyId,
              data: {
                leadId: lead.leadId,
                propertyId: lead.propertyId,
                name: lead.name,
                phone: lead.phone,
                email: lead.email,
                submittedAddress: lead.submittedAddress,
                googlePlaceId: lead.googlePlaceId,
                serviceRequested: lead.serviceRequested,
                notes: "Submitted through the All Season website quote form.",
              },
            });
            await enqueueAndPublishEvent({
              repository: new SupabaseOutboxRepository(service),
              event,
              companyId,
              send: (outbound) => inngest.send(outbound),
            });
          },
        },
      ),
  });
}
