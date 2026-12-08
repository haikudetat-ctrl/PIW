import "server-only";
import { z } from "zod";
import { LEADCONDUIT_RECEIPT_FLOW_IDS } from "@/modules/access-route/leadconduit-config";
import { booleanString, deploymentEnvironmentSchema } from "./shared";

const optionalString = z.preprocess((value) => value === "" ? undefined : value, z.string().min(1).optional());
const optionalTrackingFlag = z.preprocess(
  (value) => value === "true" || value === true ? "true" : "false",
  booleanString,
);
const optionalUrl = z.preprocess((value) => value === "" ? undefined : value, z.url().optional());
const optionalUuid = z.preprocess((value) => value === "" ? undefined : value, z.uuid().optional());
const optionalIsoDatetime = z.preprocess((value) => value === "" ? undefined : value, z.iso.datetime().optional());
const optionalSigningSecret = z.preprocess(
  (value) => value === "" ? undefined : value,
  z.string().optional().refine(
    (value) => value === undefined || Buffer.byteLength(value, "utf8") >= 32,
    "Roof assessment signing secret must be at least 32 bytes",
  ),
);

const serverEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]),
    DEPLOYMENT_ENV: deploymentEnvironmentSchema,
    VERCEL_ENV: z.enum(["development", "preview", "production"]).optional(),
    NEXT_PUBLIC_SUPABASE_URL: z.url(),
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
    SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
    INNGEST_EVENT_KEY: z.string().min(1),
    INNGEST_SIGNING_KEY: z.string().min(1),
    META_TRACKING_ENABLED: optionalTrackingFlag,
    META_PIXEL_ID: optionalString,
    META_CAPI_ACCESS_TOKEN: optionalString,
    META_GRAPH_API_VERSION: optionalString,
    META_TEST_EVENT_CODE: optionalString,
    // Meta instant form leads and their outcomes (Conversion Leads). One
    // system-user token from AllSeason's Business Manager covers all three:
    // leads_retrieval for the import, the dataset for outcome events, and
    // ads_management for the seed audience. Each part has its own flag.
    META_SYSTEM_USER_ACCESS_TOKEN: optionalString,
    META_INSTANT_FORM_COMPANY_ID: optionalUuid,
    META_INSTANT_FORM_IMPORT_ENABLED: optionalTrackingFlag,
    // Comma-separated instant form IDs to pull leads from.
    META_INSTANT_FORM_IDS: optionalString,
    META_CRM_EVENTS_ENABLED: optionalTrackingFlag,
    // The dataset (pixel) that Conversion Leads is set up on in Events Manager.
    META_CRM_DATASET_ID: optionalString,
    META_SEED_AUDIENCE_SYNC_ENABLED: optionalTrackingFlag,
    // A value-based customer list audience made once in Ads Manager.
    META_SEED_AUDIENCE_ID: optionalString,
    NEXT_PUBLIC_META_PIXEL_ID: optionalString,
    INTEGRATIONS_LEADCONDUIT_SUBMISSION_ENABLED: optionalTrackingFlag,
    INTERNAL_LEAD_EMAIL_ENABLED: optionalTrackingFlag,
    RESEND_API_KEY: optionalString,
    LEAD_NOTIFICATION_FROM_EMAIL: z.preprocess(
      (value) => value === "" ? undefined : value,
      z.email().optional(),
    ),
    // Customer-facing sender for "Email me this" preview reports. Must be a
    // Resend-verified address on the tenant's domain.
    PREVIEW_REPORT_FROM_EMAIL: z.preprocess(
      (value) => value === "" ? undefined : value,
      z.email().optional(),
    ),
    // Virtual consultation self-booking. Links are HMAC-signed with their own
    // secret; Google Calendar access is a Workspace service account acting
    // as the delegated user (domain-wide delegation, calendar.events scope).
    // Prefer keyless: the service account email plus a workload identity
    // provider that trusts Vercel OIDC. The JSON key is the fallback for
    // organizations that allow service account keys.
    VIRTUAL_BOOKING_ENABLED: optionalTrackingFlag,
    GOOGLE_CALENDAR_SERVICE_ACCOUNT_EMAIL: z.preprocess(
      (value) => value === "" ? undefined : value,
      z.email().optional(),
    ),
    GOOGLE_WORKLOAD_IDENTITY_PROVIDER: z.preprocess(
      (value) => value === "" ? undefined : value,
      z.string()
        .regex(
          /^projects\/\d+\/locations\/global\/workloadIdentityPools\/[a-z0-9-]{4,32}\/providers\/[a-z0-9-]{4,32}$/,
          "Use the full provider resource name: projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>",
        )
        .optional(),
    ),
    BOOKING_LINK_SIGNING_SECRET: z.preprocess(
      (value) => value === "" ? undefined : value,
      z.string().optional().refine(
        (value) => value === undefined || Buffer.byteLength(value, "utf8") >= 32,
        "Booking link signing secret must be at least 32 bytes",
      ),
    ),
    GOOGLE_CALENDAR_SERVICE_ACCOUNT_JSON: optionalString,
    GOOGLE_CALENDAR_DELEGATED_USER: z.preprocess(
      (value) => value === "" ? undefined : value,
      z.email().optional(),
    ),
    // Customer-facing sender for booking confirmations and reminders. Must be
    // a Resend-verified address on the tenant's domain.
    BOOKING_FROM_EMAIL: z.preprocess(
      (value) => value === "" ? undefined : value,
      z.email().optional(),
    ),
    PAID_PROVIDERS_ENABLED: booleanString,
    ROOF_ASSESSMENT_ENABLED: booleanString,
    ROOF_ASSESSMENT_PROPERTY_PREFETCH_ENABLED: booleanString,
    PROPERTY_PREVIEW_ENABLED: booleanString,
    // Guided quote chat on the estimate host. When off, chat previews open
    // the classic value-first preview page instead.
    QUOTE_CHAT_ENABLED: booleanString,
    // Value-first leads see their price in about a second and can book a video
    // call straight from it; the remaining questions move after the booking.
    QUOTE_FAST_BOOKING_ENABLED: booleanString,
    TURNSTILE_SECRET_KEY: optionalString,
    // Hostnames the Turnstile widget may render on (the website and tenant
    // estimate hosts). A verified token from any other hostname is rejected.
    TURNSTILE_ALLOWED_HOSTNAMES: z.preprocess(
      (value) => typeof value === "string"
        ? value.split(",").map((host) => host.trim().toLowerCase()).filter(Boolean)
        : [],
      z.array(z.string().min(1)),
    ),
    ROOF_ASSESSMENT_SIGNING_SECRET: optionalSigningSecret,
    PRIVACY_CONSENT_SIGNING_SECRET: optionalString,
    // Google Search Ads. Account and conversion action IDs are per company in
    // company_google_ads_settings; only the 2Stack OAuth app lives here.
    // Every Google integration is optional and fails open: a missing or
    // malformed value disables it without touching lead intake.
    AD_ATTRIBUTION_SIGNING_SECRET: optionalString,
    GOOGLE_ADS_ENABLED: optionalTrackingFlag,
    GOOGLE_ADS_API_VERSION: optionalString,
    GOOGLE_ADS_OAUTH_CLIENT_ID: optionalString,
    GOOGLE_ADS_OAUTH_CLIENT_SECRET: optionalString,
    GOOGLE_ADS_OAUTH_REFRESH_TOKEN: optionalString,
    // Ignored by the API since Sept 2026 (access follows the Cloud project);
    // sent only when set, for older API versions.
    GOOGLE_ADS_DEVELOPER_TOKEN: optionalString,
    SLACK_PAID_MEDIA_ALERTS_WEBHOOK_URL: optionalString,
    TWILIO_VERIFY_ENABLED: booleanString,
    TWILIO_API_KEY_SID: optionalString,
    TWILIO_API_KEY_SECRET: optionalString,
    TWILIO_VERIFY_SERVICE_SID: optionalString,
    // Managed SMS uses a separate subaccount per company. The global
    // TWILIO_API_KEY_* values above are for Verify only.
    SMS_ENABLED: optionalTrackingFlag,
    SMS_AUTOMATION_ENABLED: optionalTrackingFlag,
    TWILIO_SMS_CLIENTS_JSON: optionalString,
    TWILIO_ACCOUNT_SID: optionalString,
    TWILIO_AUTH_TOKEN: optionalString,
    INTEGRATIONS_LEADCONDUIT_ROOFING_RECEIVER_ENABLED: booleanString,
    INTEGRATIONS_LEADCONDUIT_VIRTUAL_QUOTE_RECEIVER_ENABLED: booleanString,
    INTEGRATIONS_LEADMASTER_ENABLED: booleanString,
    INTEGRATIONS_JOBNIMBUS_ENABLED: booleanString,
    INTEGRATIONS_JOBNIMBUS_CANARY_ENABLED: booleanString,
    // Warehouse sync ported from 2stack-roof-quote. Per-company credentials are
    // named by company_integrations.env_key_name, so no key is required here.
    INTEGRATIONS_JOBNIMBUS_SYNC_ENABLED: booleanString,
    INTEGRATIONS_CALLTOOLS_ENABLED: booleanString,
    ALL_SEASON_INTAKE_SHARED_SECRET: optionalString,
    ALL_SEASON_INTAKE_COMPANY_ID: optionalUuid,
    // Bearer token for the read-only lead export the All Season lead sheet
    // pulls (Apps Script). Needs ALL_SEASON_INTAKE_COMPANY_ID. Off when unset.
    ALL_SEASON_LEAD_EXPORT_TOKEN: z.preprocess(
      (value) => value === "" ? undefined : value,
      z.string().optional().refine(
        (value) => value === undefined || Buffer.byteLength(value, "utf8") >= 32,
        "All Season lead export token must be at least 32 bytes",
      ),
    ),
    LEADCONDUIT_ROOFING_FLOW_ID: optionalString,
    LEADCONDUIT_VIRTUAL_QUOTE_FLOW_ID: optionalString,
    LEADCONDUIT_ROOFING_WEBHOOK_TOKEN: optionalString,
    LEADCONDUIT_ROOFING_WEBHOOK_TOKEN_NEXT: optionalString,
    LEADCONDUIT_ROOFING_WEBHOOK_TOKEN_NEXT_EXPIRES_AT: optionalIsoDatetime,
    LEADCONDUIT_VIRTUAL_QUOTE_WEBHOOK_TOKEN: optionalString,
    LEADCONDUIT_VIRTUAL_QUOTE_WEBHOOK_TOKEN_NEXT: optionalString,
    LEADCONDUIT_VIRTUAL_QUOTE_WEBHOOK_TOKEN_NEXT_EXPIRES_AT: optionalIsoDatetime,
    LEADMASTER_ACCESS_TOKEN: optionalString,
    LEADMASTER_BASE_URL: optionalUrl,
    LEADMASTER_WORKGROUPS: optionalString,
    LEADMASTER_LOOKBACK_MINUTES: z.coerce.number().int().positive().default(1440),
    JOBNIMBUS_API_KEY: optionalString,
    JOBNIMBUS_BASE_URL: optionalUrl,
    JOBNIMBUS_CONTACTS_PATH: optionalString,
    JOBNIMBUS_JOBS_PATH: optionalString,
    JOBNIMBUS_INCLUDE_SOLD_VALUE: booleanString,
    JOBNIMBUS_PAGE_LIMIT: z.coerce.number().int().positive().max(500).default(50),
    JOBNIMBUS_MAX_PAGES: z.coerce.number().int().positive().max(25).default(1),
    ACCESS_ROUTE_COMPANY_ID: optionalUuid,
    CALLTOOLS_API_KEY: z.string().optional(),
    GOOGLE_MAPS_API_KEY: optionalString,
    GOOGLE_MAPS_BROWSER_API_KEY: optionalString,
    // Dedicated key for the staff roof measuring page (/roof-measure):
    // Solar Building Insights, Places Text Search, optional Elevation. Kept
    // apart from GOOGLE_MAPS_API_KEY so its spend shows on its own key.
    ROOF_MEASURE_GOOGLE_API_KEY: optionalString,
    ESTIMATE_SMS_WEBHOOK_URL: optionalUrl,
    ESTIMATE_EMAIL_WEBHOOK_URL: optionalUrl,
    ESTIMATE_DELIVERY_SHARED_SECRET: optionalString,
    // Slack is an optional downstream notification. Keep its value isolated
    // from core environment validation so a malformed webhook cannot prevent
    // lead intake, Supabase access, or Google enrichment. The Slack sender
    // owns delivery validation and records a failed handoff when fetch rejects.
    SLACK_CONTEXT_DIALER_WEBHOOK_URL: optionalString,
    CONTEXT_DIALER_BASE_URL: optionalUrl,
    VERCEL_PROJECT_PRODUCTION_URL: optionalString,
    VERCEL_URL: optionalString,
    ROOF_ESTIMATE_COMPANY_ID: optionalUuid,
    COST_INTELLIGENCE_ENABLED: booleanString,
    COST_MONTHLY_BUDGET_USD: z.coerce.number().positive().default(1500),
    SLACK_COST_DIGEST_WEBHOOK_URL: optionalString,
    VERCEL_API_TOKEN: optionalString,
    VERCEL_TEAM_ID: optionalString,
    DIGITALOCEAN_TOKEN: optionalString,
    GOOGLE_CLOUD_SERVICE_ACCOUNT_JSON: optionalString,
    GOOGLE_CLOUD_BILLING_PROJECT_ID: optionalString,
    GOOGLE_CLOUD_BILLING_TABLE: optionalString,
    SUPABASE_COST_CONFIG_JSON: optionalString,
    COST_RESOURCE_MAP_JSON: optionalString,
  })
  .superRefine((value, context) => {
    if (
      value.PAID_PROVIDERS_ENABLED &&
      ["preview", "test"].includes(value.DEPLOYMENT_ENV)
    ) {
      context.addIssue({
        code: "custom",
        path: ["PAID_PROVIDERS_ENABLED"],
        message: "Paid providers cannot be enabled in preview or test",
      });
    }
    if (value.PAID_PROVIDERS_ENABLED && !value.GOOGLE_MAPS_API_KEY) {
      context.addIssue({
        code: "custom",
        path: ["GOOGLE_MAPS_API_KEY"],
        message: "Google Maps API key is required when paid providers are enabled",
      });
    }
    if (
      value.ROOF_ASSESSMENT_PROPERTY_PREFETCH_ENABLED
      && (
        !value.ROOF_ASSESSMENT_ENABLED
        || !value.PAID_PROVIDERS_ENABLED
        || !value.GOOGLE_MAPS_API_KEY
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["ROOF_ASSESSMENT_PROPERTY_PREFETCH_ENABLED"],
        message: "Property prefetch requires roof assessments, paid providers, and a Google Maps API key",
      });
    }
    if (
      value.PROPERTY_PREVIEW_ENABLED
      && (!value.TURNSTILE_SECRET_KEY || !value.ROOF_ASSESSMENT_ENABLED || !value.PAID_PROVIDERS_ENABLED)
    ) {
      context.addIssue({
        code: "custom",
        path: ["PROPERTY_PREVIEW_ENABLED"],
        message: "Property previews require a Turnstile secret, roof assessments, and paid providers",
      });
    }
    if (value.QUOTE_FAST_BOOKING_ENABLED && !value.PROPERTY_PREVIEW_ENABLED) {
      context.addIssue({
        code: "custom",
        path: ["QUOTE_FAST_BOOKING_ENABLED"],
        message: "Fast booking runs on property previews; enable those first",
      });
    }
    if (value.QUOTE_CHAT_ENABLED && !value.PROPERTY_PREVIEW_ENABLED) {
      context.addIssue({
        code: "custom",
        path: ["QUOTE_CHAT_ENABLED"],
        message: "The quote chat runs on property previews; enable those first",
      });
    }
    const keylessGoogle = Boolean(value.GOOGLE_CALENDAR_SERVICE_ACCOUNT_EMAIL && value.GOOGLE_WORKLOAD_IDENTITY_PROVIDER);
    if (
      value.VIRTUAL_BOOKING_ENABLED
      && (
        !value.BOOKING_LINK_SIGNING_SECRET
        || !value.GOOGLE_CALENDAR_DELEGATED_USER
        || (!keylessGoogle && !value.GOOGLE_CALENDAR_SERVICE_ACCOUNT_JSON)
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["VIRTUAL_BOOKING_ENABLED"],
        message: "Virtual booking requires a link signing secret, a delegated user, and either workload identity or a service account key",
      });
    }
    if (Boolean(value.GOOGLE_CALENDAR_SERVICE_ACCOUNT_EMAIL) !== Boolean(value.GOOGLE_WORKLOAD_IDENTITY_PROVIDER)) {
      context.addIssue({
        code: "custom",
        path: ["GOOGLE_WORKLOAD_IDENTITY_PROVIDER"],
        message: "Keyless Google access needs both the service account email and the workload identity provider",
      });
    }
    if (value.ROOF_ASSESSMENT_ENABLED && !value.ROOF_ASSESSMENT_SIGNING_SECRET) {
      context.addIssue({
        code: "custom",
        path: ["ROOF_ASSESSMENT_SIGNING_SECRET"],
        message: "Roof assessment signing secret is required when assessments are enabled",
      });
    }
    if (
      value.TWILIO_VERIFY_ENABLED
      && (
        !value.TWILIO_API_KEY_SID
        || !value.TWILIO_API_KEY_SECRET
        || !value.TWILIO_VERIFY_SERVICE_SID
        || !value.ROOF_ASSESSMENT_ENABLED
        || !value.ROOF_ASSESSMENT_SIGNING_SECRET
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["TWILIO_VERIFY_ENABLED"],
        message: "Twilio Verify requires API credentials, a service SID, and assessment signing",
      });
    }
    // Client subaccount validation belongs to resolveSmsClient/sendCompanySms.
    // Invalid optional texting configuration must block SMS at that boundary,
    // not prevent core database clients and unrelated settings pages loading.
    const readIntegrations = [
      [value.INTEGRATIONS_LEADMASTER_ENABLED, value.LEADMASTER_ACCESS_TOKEN, "LEADMASTER_ACCESS_TOKEN"],
      [value.INTEGRATIONS_JOBNIMBUS_ENABLED, value.JOBNIMBUS_API_KEY, "JOBNIMBUS_API_KEY"],
    ] as const;
    for (const [enabled, credential, path] of readIntegrations) {
      if (enabled && !credential) {
        context.addIssue({
          code: "custom",
          path: [path],
          message: `${path} is required when its read integration is enabled`,
        });
      }
    }
    const leadConduitFlows = [
      {
        flowId: value.LEADCONDUIT_ROOFING_FLOW_ID,
        activeToken: value.LEADCONDUIT_ROOFING_WEBHOOK_TOKEN,
        nextToken: value.LEADCONDUIT_ROOFING_WEBHOOK_TOKEN_NEXT,
        nextTokenExpiry: value.LEADCONDUIT_ROOFING_WEBHOOK_TOKEN_NEXT_EXPIRES_AT,
        receiver: value.INTEGRATIONS_LEADCONDUIT_ROOFING_RECEIVER_ENABLED,
        flowIdPath: "LEADCONDUIT_ROOFING_FLOW_ID",
        tokenPath: "LEADCONDUIT_ROOFING_WEBHOOK_TOKEN",
        nextTokenExpiryPath: "LEADCONDUIT_ROOFING_WEBHOOK_TOKEN_NEXT_EXPIRES_AT",
        approvedFlowId: LEADCONDUIT_RECEIPT_FLOW_IDS.roofing,
      },
      {
        flowId: value.LEADCONDUIT_VIRTUAL_QUOTE_FLOW_ID,
        activeToken: value.LEADCONDUIT_VIRTUAL_QUOTE_WEBHOOK_TOKEN,
        nextToken: value.LEADCONDUIT_VIRTUAL_QUOTE_WEBHOOK_TOKEN_NEXT,
        nextTokenExpiry: value.LEADCONDUIT_VIRTUAL_QUOTE_WEBHOOK_TOKEN_NEXT_EXPIRES_AT,
        receiver: value.INTEGRATIONS_LEADCONDUIT_VIRTUAL_QUOTE_RECEIVER_ENABLED,
        flowIdPath: "LEADCONDUIT_VIRTUAL_QUOTE_FLOW_ID",
        tokenPath: "LEADCONDUIT_VIRTUAL_QUOTE_WEBHOOK_TOKEN",
        nextTokenExpiryPath: "LEADCONDUIT_VIRTUAL_QUOTE_WEBHOOK_TOKEN_NEXT_EXPIRES_AT",
        approvedFlowId: LEADCONDUIT_RECEIPT_FLOW_IDS["roofing-virtual-quote"],
      },
    ] as const;

    for (const flow of leadConduitFlows) {
      if (flow.receiver && !flow.flowId) {
        context.addIssue({
          code: "custom",
          path: [flow.flowIdPath],
          message: `${flow.flowIdPath} is required when its LeadConduit receiver is enabled`,
        });
      }
      if (flow.receiver && !value.ACCESS_ROUTE_COMPANY_ID) {
        context.addIssue({
          code: "custom",
          path: ["ACCESS_ROUTE_COMPANY_ID"],
          message: "ACCESS_ROUTE_COMPANY_ID is required when a LeadConduit receiver is enabled",
        });
      }
      if (flow.receiver && !flow.activeToken) {
        context.addIssue({
          code: "custom",
          path: [flow.tokenPath],
          message: `${flow.tokenPath} is required when its LeadConduit receiver is enabled`,
        });
      }
      if (flow.receiver && flow.flowId !== flow.approvedFlowId) {
        context.addIssue({
          code: "custom",
          path: [flow.flowIdPath],
          message: `${flow.flowIdPath} must equal ${flow.approvedFlowId} when its LeadConduit receiver is enabled`,
        });
      }
      if (flow.nextToken && !flow.nextTokenExpiry) {
        context.addIssue({
          code: "custom",
          path: [flow.nextTokenExpiryPath],
          message: `${flow.nextTokenExpiryPath} is required when a next LeadConduit webhook token is configured`,
        });
      }
    }
    const roofingTokens = new Set([
      value.LEADCONDUIT_ROOFING_WEBHOOK_TOKEN,
      value.LEADCONDUIT_ROOFING_WEBHOOK_TOKEN_NEXT,
    ].filter((token): token is string => Boolean(token)));
    const virtualQuoteTokens = new Set([
      value.LEADCONDUIT_VIRTUAL_QUOTE_WEBHOOK_TOKEN,
      value.LEADCONDUIT_VIRTUAL_QUOTE_WEBHOOK_TOKEN_NEXT,
    ].filter((token): token is string => Boolean(token)));
    if ([...roofingTokens].some((token) => virtualQuoteTokens.has(token))) {
      context.addIssue({
        code: "custom",
        path: ["LEADCONDUIT_VIRTUAL_QUOTE_WEBHOOK_TOKEN"],
        message: "LeadConduit webhook tokens must not be shared across flows",
      });
    }
    if (
      (value.ESTIMATE_SMS_WEBHOOK_URL || value.ESTIMATE_EMAIL_WEBHOOK_URL) &&
      !value.ESTIMATE_DELIVERY_SHARED_SECRET
    ) {
      context.addIssue({
        code: "custom",
        path: ["ESTIMATE_DELIVERY_SHARED_SECRET"],
        message: "Estimate delivery webhooks require a shared secret",
      });
    }
    if (
      Boolean(value.ALL_SEASON_INTAKE_SHARED_SECRET) !==
      Boolean(value.ALL_SEASON_INTAKE_COMPANY_ID)
    ) {
      context.addIssue({
        code: "custom",
        path: ["ALL_SEASON_INTAKE_COMPANY_ID"],
        message: "All Season intake requires both its company ID and shared secret",
      });
    }
    if (value.INTERNAL_LEAD_EMAIL_ENABLED && !value.RESEND_API_KEY) {
      context.addIssue({
        code: "custom",
        path: ["RESEND_API_KEY"],
        message: "RESEND_API_KEY is required when internal lead email is enabled",
      });
    }
    if (value.INTERNAL_LEAD_EMAIL_ENABLED && !value.LEAD_NOTIFICATION_FROM_EMAIL) {
      context.addIssue({
        code: "custom",
        path: ["LEAD_NOTIFICATION_FROM_EMAIL"],
        message: "LEAD_NOTIFICATION_FROM_EMAIL is required when internal lead email is enabled",
      });
    }
    if (value.INTERNAL_LEAD_EMAIL_ENABLED && !value.VERCEL_PROJECT_PRODUCTION_URL) {
      context.addIssue({
        code: "custom",
        path: ["VERCEL_PROJECT_PRODUCTION_URL"],
        message: "VERCEL_PROJECT_PRODUCTION_URL is required when internal lead email is enabled",
      });
    }
    if (
      (value.INTEGRATIONS_LEADCONDUIT_SUBMISSION_ENABLED || value.INTERNAL_LEAD_EMAIL_ENABLED)
      && !value.ACCESS_ROUTE_COMPANY_ID
    ) {
      context.addIssue({
        code: "custom",
        path: ["ACCESS_ROUTE_COMPANY_ID"],
        message: "ACCESS_ROUTE_COMPANY_ID is required when lead distribution is enabled",
      });
    }
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export type MetaTrackingConfiguration = {
  pixelId: string;
  accessToken: string;
  graphApiVersion: string;
  testEventCode: string | undefined;
};

export type LeadDistributionConfiguration = {
  companyId: string | null;
  activeProspect: {enabled: true} | null;
  internalEmail: {
    apiKey: string;
    fromEmail: string;
    appBaseUrl: string;
  } | null;
};

export function resolveLeadDistributionConfiguration(
  environment: Pick<ServerEnv,
    | "INTEGRATIONS_LEADCONDUIT_SUBMISSION_ENABLED"
    | "INTERNAL_LEAD_EMAIL_ENABLED"
    | "RESEND_API_KEY"
    | "LEAD_NOTIFICATION_FROM_EMAIL"
    | "VERCEL_PROJECT_PRODUCTION_URL"
    | "ACCESS_ROUTE_COMPANY_ID"
  >,
): LeadDistributionConfiguration {
  const productionUrl = environment.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  return {
    companyId: environment.ACCESS_ROUTE_COMPANY_ID ?? null,
    activeProspect: environment.INTEGRATIONS_LEADCONDUIT_SUBMISSION_ENABLED
      ? {enabled: true}
      : null,
    internalEmail: environment.INTERNAL_LEAD_EMAIL_ENABLED
      ? {
          apiKey: environment.RESEND_API_KEY!,
          fromEmail: environment.LEAD_NOTIFICATION_FROM_EMAIL!,
          appBaseUrl: productionUrl!.startsWith("http") ? productionUrl! : `https://${productionUrl}`,
        }
      : null,
  };
}

/**
 * Meta and privacy settings are deliberately fail-open for canonical business
 * operations: an incomplete or malformed tracking configuration disables the
 * optional integration instead of preventing lead/quote persistence.
 */
export function resolveMetaTrackingConfiguration(
  environment: Pick<ServerEnv,
    | "META_TRACKING_ENABLED"
    | "META_PIXEL_ID"
    | "NEXT_PUBLIC_META_PIXEL_ID"
    | "META_CAPI_ACCESS_TOKEN"
    | "META_GRAPH_API_VERSION"
    | "META_TEST_EVENT_CODE"
    | "PRIVACY_CONSENT_SIGNING_SECRET"
    | "DEPLOYMENT_ENV"
    | "VERCEL_ENV"
  >,
): MetaTrackingConfiguration | null {
  const pixelId = environment.META_PIXEL_ID?.trim() ?? "";
  const publicPixelId = environment.NEXT_PUBLIC_META_PIXEL_ID?.trim() ?? "";
  const accessToken = environment.META_CAPI_ACCESS_TOKEN?.trim() ?? "";
  const graphApiVersion = environment.META_GRAPH_API_VERSION?.trim() ?? "";
  const privacySigningSecret = environment.PRIVACY_CONSENT_SIGNING_SECRET;
  const productionDeployment = environment.VERCEL_ENV
    ? environment.VERCEL_ENV === "production"
    : environment.DEPLOYMENT_ENV === "production";
  if (
    !environment.META_TRACKING_ENABLED
    || !/^\d{6,32}$/.test(pixelId)
    || pixelId !== publicPixelId
    || !accessToken
    || !/^v\d+\.\d+$/.test(graphApiVersion)
    || !privacySigningSecret
    || Buffer.byteLength(privacySigningSecret, "utf8") < 32
    || (productionDeployment && environment.META_TEST_EVENT_CODE)
  ) return null;
  return {
    pixelId,
    accessToken,
    graphApiVersion,
    testEventCode: environment.META_TEST_EVENT_CODE,
  };
}

export type GoogleAdsConfiguration = {
  apiVersion: string;
  oauth: {clientId: string; clientSecret: string; refreshToken: string};
  developerToken: string | null;
};

/**
 * Credentials for the Google Ads API. Null disables every live Google call;
 * per-company dry run and kill switches live in company_google_ads_settings.
 */
export function resolveGoogleAdsConfiguration(
  environment: Pick<ServerEnv,
    | "GOOGLE_ADS_ENABLED"
    | "GOOGLE_ADS_API_VERSION"
    | "GOOGLE_ADS_OAUTH_CLIENT_ID"
    | "GOOGLE_ADS_OAUTH_CLIENT_SECRET"
    | "GOOGLE_ADS_OAUTH_REFRESH_TOKEN"
    | "GOOGLE_ADS_DEVELOPER_TOKEN"
  >,
): GoogleAdsConfiguration | null {
  const apiVersion = environment.GOOGLE_ADS_API_VERSION?.trim() ?? "";
  const clientId = environment.GOOGLE_ADS_OAUTH_CLIENT_ID?.trim() ?? "";
  const clientSecret = environment.GOOGLE_ADS_OAUTH_CLIENT_SECRET?.trim() ?? "";
  const refreshToken = environment.GOOGLE_ADS_OAUTH_REFRESH_TOKEN?.trim() ?? "";
  if (
    !environment.GOOGLE_ADS_ENABLED
    || !/^v\d{2,3}$/.test(apiVersion)
    || !clientId
    || !clientSecret
    || !refreshToken
  ) return null;
  return {
    apiVersion,
    oauth: {clientId, clientSecret, refreshToken},
    developerToken: environment.GOOGLE_ADS_DEVELOPER_TOKEN?.trim() || null,
  };
}

/** The shared website/PIW secret for first-party ad attribution tokens. */
export function resolveAdAttributionSecret(
  environment: Pick<ServerEnv, "AD_ATTRIBUTION_SIGNING_SECRET">,
): string | null {
  const secret = environment.AD_ATTRIBUTION_SIGNING_SECRET;
  return secret && Buffer.byteLength(secret, "utf8") >= 32 ? secret : null;
}

export function parseServerEnv(values: Record<string, string | undefined>) {
  return serverEnvSchema.parse(values);
}
