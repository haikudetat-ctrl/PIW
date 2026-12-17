import "server-only";
import {z} from "zod";
import {LEADCONDUIT_RECEIPT_FLOW_IDS} from "@/modules/access-route/leadconduit-config";
import {
  buildInternalLeadEmail,
  classifyLeadConduitResponse,
  internalEmailOnlySources,
  toLeadConduitForm,
  type LeadConduitResult,
  type MetaDistributionLead,
  type LeadDistributionSource,
  type WebLeadSource,
} from "./meta-lead-distribution";

export type LeadConduitSubmissionTarget = "primary" | "secondary";

const LEADCONDUIT_SUBMISSION_URLS: Record<LeadConduitSubmissionTarget, string> = {
  primary: "https://app.leadconduit.com/flows/6377949a81800d03d54119b5/sources/6a999da372afc3570dc712a1/submit",
  secondary: "https://app.leadconduit.com/flows/68d597a7e5a45ce2a9c822fe/sources/6a999da372afc3570dc712a1/submit",
};
const RESEND_EMAIL_URL = "https://api.resend.com/emails";
// Internal lead alerts go to both AllSeason inboxes, except website solar
// leads (solar and solar + roofing), which go to the solar inbox only.
const INTERNAL_RECIPIENTS = ["roofingleads@allseason.solar", "allseasonsolar@ymail.com"];
const WEB_SOLAR_RECIPIENTS = ["allseasonsolar@ymail.com"];

export function internalLeadRecipients(source: LeadDistributionSource): string[] {
  return source === "Web Solar" ? [...WEB_SOLAR_RECIPIENTS] : [...INTERNAL_RECIPIENTS];
}
const REQUEST_TIMEOUT_MS = 10_000;

type Fetcher = typeof fetch;

async function jsonBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

type WebLeadConduitUrls = Record<WebLeadSource, string>;

export function resolveWebLeadConduitUrls(
  solar = process.env.ALL_SEASON_WEB_SOLAR_LEADCONDUIT_URL,
  roofing = process.env.ALL_SEASON_WEB_ROOFING_LEADCONDUIT_URL,
): WebLeadConduitUrls | null {
  const pattern = /^https:\/\/app\.leadconduit\.com\/flows\/([a-f0-9]{24})\/sources\/[a-f0-9]{24}\/submit$/;
  const solarFlow = solar?.match(pattern)?.[1];
  const roofingFlow = roofing?.match(pattern)?.[1];
  if (!solar || !roofing || !solarFlow
      || Object.values(LEADCONDUIT_RECEIPT_FLOW_IDS).some((id) => id === solarFlow)
      || roofingFlow !== LEADCONDUIT_RECEIPT_FLOW_IDS["roofing-virtual-quote"]) {
    return null;
  }
  return {"Web Solar": solar, "Web Roofing": roofing};
}

export class LeadConduitSubmissionClient {
  constructor(
    private readonly fetcher: Fetcher = fetch,
    private readonly webUrls: WebLeadConduitUrls | null = null,
  ) {}

  async send(
    lead: MetaDistributionLead,
    source: LeadDistributionSource,
    target: LeadConduitSubmissionTarget = "primary",
  ): Promise<LeadConduitResult> {
    if ((internalEmailOnlySources as readonly string[]).includes(source)) {
      return {status: "permanent_failed", externalId: null, reason: "unexpected_leadconduit_source"};
    }
    const isWebSource = source === "Web Solar" || source === "Web Roofing";
    const url = isWebSource ? this.webUrls?.[source] : LEADCONDUIT_SUBMISSION_URLS[target];
    if (!url) return {status: "permanent_failed", externalId: null, reason: "web_source_not_configured"};
    try {
      const response = await this.fetcher(url, {
        ...(isWebSource ? {redirect: "error" as const} : {}),
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "PIW-Lead-Distribution/1.0",
        },
        body: toLeadConduitForm(lead, source),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return classifyLeadConduitResponse(response.status, await jsonBody(response));
    } catch {
      return {status: "retryable_failed", externalId: null, reason: "transport_error"};
    }
  }
}

const resendSuccessSchema = z.object({id: z.string().min(1)}).passthrough();

export class ResendLeadNotificationClient {
  private readonly fetcher: Fetcher;

  constructor(private readonly configuration: {
    apiKey: string;
    fromEmail: string;
    appBaseUrl: string;
    fetcher?: Fetcher;
  }) {
    this.fetcher = configuration.fetcher ?? fetch;
  }

  async send(lead: MetaDistributionLead, source: LeadDistributionSource): Promise<LeadConduitResult> {
    const email = buildInternalLeadEmail(
      lead,
      source,
      `${this.configuration.appBaseUrl}/leads/${lead.id}`,
    );
    try {
      const response = await this.fetcher(RESEND_EMAIL_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.configuration.apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": `lead-notification/${lead.id}`,
          "User-Agent": "PIW-Lead-Distribution/1.0",
        },
        body: JSON.stringify({
          from: `All Season Roofing <${this.configuration.fromEmail}>`,
          to: internalLeadRecipients(source),
          subject: email.subject,
          text: email.text,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const body = await jsonBody(response);
      const success = resendSuccessSchema.safeParse(body);
      if (response.ok && success.success) {
        return {status: "sent", externalId: success.data.id, reason: null};
      }
      if (response.status === 429 || response.status >= 500) {
        return {status: "retryable_failed", externalId: null, reason: `HTTP ${response.status}`};
      }
      return {status: "permanent_failed", externalId: null, reason: `HTTP ${response.status}`};
    } catch {
      return {status: "retryable_failed", externalId: null, reason: "transport_error"};
    }
  }
}
