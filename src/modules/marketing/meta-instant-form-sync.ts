import type { MetaInstantFormRepository } from "./meta-instant-form-repository";
import { parseInstantFormLead } from "./meta-instant-forms";
import { META_CRM_BATCH_SIZE, type MetaCrmBatchResult, type MetaCrmEvent } from "./meta-crm-events";
import { toSeedRow, type SeedAudienceResult } from "./meta-seed-audience";

// Meta keeps instant form leads for 90 days, so the first run backfills that.
const BACKFILL_DAYS = 90;
// Re-read an hour before the newest stored lead, in case Meta's clock and
// ours disagree or a lead lands late. Imports are idempotent.
const OVERLAP_MS = 60 * 60 * 1000;
const MAX_SEND_BATCHES_PER_RUN = 8;

export interface FormLeadSource {
  listFormLeads(formId: string, since: Date): Promise<unknown[]>;
}

export interface CrmEventSender {
  send(events: MetaCrmEvent[]): Promise<MetaCrmBatchResult>;
}

export interface SeedAudienceReplacer {
  replace(rows: Array<Array<string | number>>): Promise<SeedAudienceResult>;
}

export function parseFormIds(value: string | undefined): string[] {
  return [...new Set((value ?? "").split(",").map((id) => id.trim()).filter((id) => /^\d{1,20}$/.test(id)))];
}

export async function importInstantFormLeads(input: {
  companyId: string;
  formIds: string[];
  source: FormLeadSource;
  repository: MetaInstantFormRepository;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const summary = { fetched: 0, imported: 0, skipped: 0, failedForms: [] as string[] };

  for (const formId of input.formIds) {
    try {
      const latest = await input.repository.latestImportedAt(input.companyId, formId);
      const since = latest
        ? new Date(latest.getTime() - OVERLAP_MS)
        : new Date(now.getTime() - BACKFILL_DAYS * 24 * 60 * 60 * 1000);
      const leads = await input.source.listFormLeads(formId, since);
      summary.fetched += leads.length;
      for (const raw of leads) {
        let parsed;
        try {
          parsed = parseInstantFormLead(raw, formId);
        } catch {
          // A malformed lead is skipped, never guessed at. It stays in Meta.
          summary.skipped += 1;
          continue;
        }
        const result = await input.repository.importLead(input.companyId, parsed);
        if (result.isNew) summary.imported += 1;
      }
    } catch {
      // One form failing must not stop the others; the next run retries.
      summary.failedForms.push(formId);
    }
  }
  return summary;
}

export async function sendQueuedOutcomes(input: {
  companyId: string;
  repository: MetaInstantFormRepository;
  sender: CrmEventSender;
}) {
  const queued = await input.repository.queueOutcomes(input.companyId);
  const summary = { queued, sent: 0, failed: 0 };

  for (let batch = 0; batch < MAX_SEND_BATCHES_PER_RUN; batch += 1) {
    const events = await input.repository.claimOutcomes(META_CRM_BATCH_SIZE);
    if (!events.length) break;
    const result = await input.sender.send(events);
    await input.repository.completeOutcomes(events.map((event) => event.deliveryId), result);
    if (result.outcome === "sent") {
      summary.sent += events.length;
    } else {
      summary.failed += events.length;
      break;
    }
  }
  return summary;
}

export async function replaceSeedAudience(input: {
  companyId: string;
  months: number;
  quotedFloorValue: number;
  repository: MetaInstantFormRepository;
  audience: SeedAudienceReplacer;
}) {
  const source = await input.repository.seedAudienceRows(input.companyId, input.months, input.quotedFloorValue);
  const rows = source.map(toSeedRow).filter((row): row is Array<string | number> => row !== null);
  const result = await input.audience.replace(rows);
  return { candidates: source.length, ...result };
}
