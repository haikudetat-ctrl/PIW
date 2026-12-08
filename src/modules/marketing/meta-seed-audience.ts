import { z } from "zod";
import { hashMetaValue } from "./meta-events";

// Seed list for a value-based lookalike: JobNimbus customers who got a quote,
// signed or finished a job, valued by what they bought. The audience is made
// once in Ads Manager as a value-based customer list; this replaces its people.
// Docs: https://developers.facebook.com/docs/marketing-api/audiences/guides/custom-audiences

const META_GRAPH_ORIGIN = "https://graph.facebook.com";
const META_REQUEST_TIMEOUT_MS = 20_000;
const MAX_ROWS_PER_REQUEST = 10_000;
// Built at runtime: the ES2017 compile target rejects \p{} in a regex literal.
const NON_LETTER = new RegExp("[^\\p{L}]", "gu");

export const SEED_SCHEMA = ["EMAIL", "PHONE", "FN", "LN", "ZIP", "ST", "COUNTRY", "LOOKALIKE_VALUE"] as const;

export type SeedAudienceSourceRow = {
  emailNormalized: string | null;
  phoneNormalized: string | null;
  firstName: string | null;
  lastName: string | null;
  zip: string | null;
  state: string | null;
  lookalikeValue: number;
};

const US_STATE_NAMES: Record<string, string> = {
  "new jersey": "nj", pennsylvania: "pa", delaware: "de", "new york": "ny", maryland: "md",
  connecticut: "ct",
};

function hashOrEmpty(value: string | null | undefined): string {
  return value ? hashMetaValue(value) : "";
}

function normalizeName(value: string | null): string | null {
  const name = value?.trim().toLowerCase().normalize("NFKC").replace(NON_LETTER, "");
  return name || null;
}

function normalizeState(value: string | null): string | null {
  const state = value?.trim().toLowerCase();
  if (!state) return null;
  if (/^[a-z]{2}$/.test(state)) return state;
  return US_STATE_NAMES[state] ?? null;
}

/** One hashed row in SEED_SCHEMA order, or null when nothing can match. */
export function toSeedRow(row: SeedAudienceSourceRow): Array<string | number> | null {
  const email = row.emailNormalized?.trim().toLowerCase() || null;
  const phone = row.phoneNormalized?.replace(/\D/g, "") || null;
  const phoneWithCountry = phone && phone.length === 10 ? `1${phone}` : phone;
  if (!email && !phoneWithCountry) return null;
  const zip = row.zip?.trim().match(/^\d{5}/)?.[0] ?? null;

  return [
    hashOrEmpty(email),
    hashOrEmpty(phoneWithCountry),
    hashOrEmpty(normalizeName(row.firstName)),
    hashOrEmpty(normalizeName(row.lastName)),
    hashOrEmpty(zip),
    hashOrEmpty(normalizeState(row.state)),
    hashMetaValue("us"),
    Math.max(0, Math.round(row.lookalikeValue * 100) / 100),
  ];
}

export type SeedAudienceResult = {
  outcome: "replaced" | "failed";
  rowsSent: number;
  diagnostic: string;
};

export class MetaSeedAudienceClient {
  constructor(private readonly config: {
    audienceId: string;
    accessToken: string;
    graphApiVersion: string;
    fetchImpl?: typeof fetch;
    sessionId?: () => number;
  }) {
    if (!/^\d+$/.test(config.audienceId)) throw new Error("Invalid Meta audience ID");
    if (!/^v\d+\.\d+$/.test(config.graphApiVersion)) throw new Error("Invalid Graph API version");
    if (!config.accessToken.trim()) throw new Error("Missing Meta access token");
  }

  /** Replaces everyone in the audience with these rows, in one replace session. */
  async replace(rows: Array<Array<string | number>>): Promise<SeedAudienceResult> {
    if (!rows.length) return { outcome: "failed", rowsSent: 0, diagnostic: "no_rows" };
    const sessionId = this.config.sessionId?.() ?? Date.now();
    const batches: Array<Array<Array<string | number>>> = [];
    for (let start = 0; start < rows.length; start += MAX_ROWS_PER_REQUEST) {
      batches.push(rows.slice(start, start + MAX_ROWS_PER_REQUEST));
    }

    let sent = 0;
    for (const [index, batch] of batches.entries()) {
      const result = await this.post({
        payload: { schema: SEED_SCHEMA, data: batch },
        session: {
          session_id: sessionId,
          batch_seq: index + 1,
          last_batch_flag: index === batches.length - 1,
          estimated_num_total: rows.length,
        },
      });
      if (result) return { outcome: "failed", rowsSent: sent, diagnostic: result };
      sent += batch.length;
    }
    return { outcome: "replaced", rowsSent: sent, diagnostic: "ok" };
  }

  private async post(body: unknown): Promise<string | null> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), META_REQUEST_TIMEOUT_MS);
    try {
      const response = await (this.config.fetchImpl ?? fetch)(
        `${META_GRAPH_ORIGIN}/${this.config.graphApiVersion}/${this.config.audienceId}/usersreplace`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${this.config.accessToken}`,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        },
      );
      if (response.ok) return null;
      const json = await response.json().catch(() => null);
      const code = z.object({ error: z.object({ code: z.number() }) }).safeParse(json);
      return code.success ? `meta_error:${code.data.error.code}` : `http_${response.status}`;
    } catch {
      return controller.signal.aborted ? "timeout" : "network_error";
    } finally {
      clearTimeout(timeout);
    }
  }
}
