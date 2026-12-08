import { z } from "zod";
import { hashMetaValue } from "./meta-events";

// Conversion Leads: funnel stages for instant form leads, sent to the dataset
// Events Manager connected the CRM to. Meta matches on the Meta lead ID first;
// hashed email and phone help when the ID is missing.
// Docs: https://developers.facebook.com/docs/marketing-api/conversions-api/conversion-leads-integration

const META_GRAPH_ORIGIN = "https://graph.facebook.com";
const META_REQUEST_TIMEOUT_MS = 10_000;
export const META_CRM_BATCH_SIZE = 250;

export const metaCrmStages = [
  "Homeowner",
  "Renter Disqualified",
  "Appointment Set",
  "Quoted",
  "Sold",
  "Job Completed",
] as const;
export type MetaCrmStage = (typeof metaCrmStages)[number];

export type MetaCrmEvent = {
  deliveryId: string;
  metaLeadId: string;
  stage: MetaCrmStage;
  eventTime: string;
  value: number | null;
  emailNormalized: string | null;
  phoneE164: string | null;
};

export type MetaCrmBatchResult = {
  outcome: "sent" | "retryable_failed" | "permanent_failed";
  httpStatus: number | null;
  diagnostic: string;
};

const LEAD_ID_TOKEN = "__META_LEAD_ID__";

/**
 * Meta lead IDs are up to 17 digits, past what a JS number holds exactly, and
 * Meta wants lead_id as a number. The ID is written into the JSON as its
 * digits rather than round-tripped through Number.
 */
export function buildMetaCrmPayload(events: MetaCrmEvent[]): string {
  const data = events.map((event) => {
    if (!/^\d{6,20}$/.test(event.metaLeadId)) throw new Error("Invalid Meta lead ID");
    const eventTime = Date.parse(event.eventTime);
    if (!Number.isFinite(eventTime)) throw new Error("Invalid event time");
    const phoneDigits = event.phoneE164?.replace(/\D/g, "");
    return {
      event_name: event.stage,
      event_time: Math.floor(eventTime / 1000),
      action_source: "system_generated",
      user_data: {
        lead_id: `${LEAD_ID_TOKEN}${event.metaLeadId}${LEAD_ID_TOKEN}`,
        ...(event.emailNormalized ? { em: [hashMetaValue(event.emailNormalized)] } : {}),
        ...(phoneDigits ? { ph: [hashMetaValue(phoneDigits)] } : {}),
      },
      custom_data: {
        event_source: "crm",
        lead_event_source: "PIW",
        ...(event.value !== null && event.value > 0 ? { value: event.value, currency: "USD" } : {}),
      },
    };
  });
  return JSON.stringify({ data }).replace(
    new RegExp(`"${LEAD_ID_TOKEN}(\\d+)${LEAD_ID_TOKEN}"`, "g"),
    "$1",
  );
}

const successSchema = z.object({
  events_received: z.number().int().nonnegative(),
  fbtrace_id: z.string().optional(),
});

export class MetaCrmEventsClient {
  constructor(private readonly config: {
    datasetId: string;
    accessToken: string;
    graphApiVersion: string;
    fetchImpl?: typeof fetch;
  }) {
    if (!/^\d+$/.test(config.datasetId)) throw new Error("Invalid Meta dataset ID");
    if (!/^v\d+\.\d+$/.test(config.graphApiVersion)) throw new Error("Invalid Graph API version");
    if (!config.accessToken.trim()) throw new Error("Missing Meta access token");
  }

  async send(events: MetaCrmEvent[]): Promise<MetaCrmBatchResult> {
    if (!events.length) return { outcome: "sent", httpStatus: null, diagnostic: "empty" };
    let body: string;
    try {
      body = buildMetaCrmPayload(events);
    } catch {
      return { outcome: "permanent_failed", httpStatus: null, diagnostic: "invalid_payload" };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), META_REQUEST_TIMEOUT_MS);
    try {
      const response = await (this.config.fetchImpl ?? fetch)(
        `${META_GRAPH_ORIGIN}/${this.config.graphApiVersion}/${this.config.datasetId}/events`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${this.config.accessToken}`,
          },
          body,
          signal: controller.signal,
        },
      );
      const json = await response.json().catch(() => null);
      if (response.ok) {
        const parsed = successSchema.safeParse(json);
        return parsed.success && parsed.data.events_received === events.length
          ? { outcome: "sent", httpStatus: response.status, diagnostic: parsed.data.fbtrace_id ?? "ok" }
          : { outcome: "permanent_failed", httpStatus: response.status, diagnostic: "invalid_response" };
      }
      const code = z.object({ error: z.object({ code: z.number() }) }).safeParse(json);
      const diagnostic = code.success ? `meta_error:${code.data.error.code}` : `http_${response.status}`;
      const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
      return { outcome: retryable ? "retryable_failed" : "permanent_failed", httpStatus: response.status, diagnostic };
    } catch {
      return {
        outcome: "retryable_failed",
        httpStatus: null,
        diagnostic: controller.signal.aborted ? "timeout" : "network_error",
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}
