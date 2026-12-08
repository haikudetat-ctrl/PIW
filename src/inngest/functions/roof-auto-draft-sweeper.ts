import "server-only";
import type {SupabaseClient} from "@supabase/supabase-js";
import {geocodeAddress, lookupSolar} from "@/app/api/roof-measure/solar/lookup";
import {inngest} from "@/inngest/client";
import type {Database, Json} from "@/lib/database.types";
import {createServiceClient} from "@/lib/supabase/service";
import {draftRoofFromAddress, type AutoDraftDeps, type AutoDraftOutcome} from "@/modules/roof-measure/auto-draft";
import {
  MAX_AUTO_DRAFT_ATTEMPTS,
  readAutoDraftConfig,
  retryDelayMinutes,
  type AutoDraftConfig,
} from "@/modules/roof-measure/auto-draft-config";

// Draws a roof for each new ActiveProspect (LeadConduit) lead. Every five
// minutes it queues intakes received since ROOF_AUTO_DRAFTS_START_AT, claims a
// small batch, and saves each roof as an unreviewed auto draft on
// /roof-measure. Off unless ROOF_AUTO_DRAFTS_ENABLED is "true" (and not served
// at all when off; see scheduleGates.roofAutoDrafts).

const SOLAR_MONTHLY_CALL_LIMIT = 9_500; // shared with the roof estimate worker

export type ClaimedDraft = {id: string; source_lead_id: string; address: string | null; attempts: number};

export interface AutoDraftRepository {
  enqueue(config: AutoDraftConfig): Promise<number>;
  claim(config: AutoDraftConfig): Promise<ClaimedDraft[]>;
  settle(input: {
    id: string;
    status: string;
    engine: string | null;
    errorCategory: string | null;
    retryAfterMinutes: number | null;
    measurement: Json | null;
  }): Promise<void>;
  reserveSolarCall(): Promise<boolean>;
}

export function createSupabaseAutoDraftRepository(client: SupabaseClient<Database>): AutoDraftRepository {
  return {
    async enqueue(config) {
      const {data, error} = await client.rpc("enqueue_leadconduit_roof_auto_drafts", {
        p_company_id: config.companyId,
        p_since: config.startAt,
      });
      if (error) throw new Error("Roof auto-draft enqueue failed");
      return data ?? 0;
    },
    async claim(config) {
      const {data, error} = await client.rpc("claim_roof_auto_drafts", {
        p_company_id: config.companyId,
        p_limit: config.batchSize,
        p_daily_limit: config.dailyLimit,
      });
      if (error) throw new Error("Roof auto-draft claim failed");
      return data ?? [];
    },
    async settle(input) {
      const {error} = await client.rpc("settle_roof_auto_draft", {
        p_id: input.id,
        p_status: input.status,
        p_engine: input.engine ?? undefined,
        p_error_category: input.errorCategory ?? undefined,
        p_retry_after: input.retryAfterMinutes === null ? undefined : `${input.retryAfterMinutes} minutes`,
        p_measurement: input.measurement ?? undefined,
      });
      // Postgres's message names the constraint or the bad cast, never row values.
      if (error) throw new Error(`Roof auto-draft settle failed: ${error.code ?? "unknown"} ${error.message}`.slice(0, 300));
    },
    async reserveSolarCall() {
      const today = new Date();
      const periodStart = `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, "0")}-01`;
      const {data, error} = await client.rpc("reserve_provider_usage", {
        p_api_name: "google_solar_building_insights",
        p_period_start: periodStart,
        p_limit: SOLAR_MONTHLY_CALL_LIMIT,
      });
      if (error || !data?.[0]) throw new Error("Failed to reserve Google Solar usage");
      return data[0].allowed;
    },
  };
}

export function googleAutoDraftDeps(config: AutoDraftConfig, repository: AutoDraftRepository, fetchImpl: typeof fetch = fetch): AutoDraftDeps {
  const lookupDeps = {apiKey: config.apiKey, fetch: fetchImpl, cacheDir: null};
  return {
    states: config.states,
    async geocode(address) {
      try {
        return await geocodeAddress(lookupDeps, address);
      } catch (error) {
        if (error instanceof Error && error.message === "Google could not find that address") return null;
        throw error;
      }
    },
    async fetchSolar(location, quality) {
      if (!(await repository.reserveSolarCall())) return "over_budget";
      const result = await lookupSolar(lookupDeps, location, quality);
      return result.value.status === "success" ? {status: "success", raw: result.value.raw} : {status: "no_coverage"};
    },
  };
}

/** What to record for a claimed draft, given the outcome or the error from drawing it. */
export function settlementFor(
  draft: ClaimedDraft,
  result: {outcome: AutoDraftOutcome} | {error: unknown},
): Parameters<AutoDraftRepository["settle"]>[0] {
  if ("error" in result) {
    if (draft.attempts >= MAX_AUTO_DRAFT_ATTEMPTS) {
      return {id: draft.id, status: "failed", engine: null, errorCategory: "provider_error", retryAfterMinutes: null, measurement: null};
    }
    return {id: draft.id, status: "queued", engine: null, errorCategory: "provider_error", retryAfterMinutes: retryDelayMinutes(draft.attempts), measurement: null};
  }
  const {outcome} = result;
  if (outcome.status === "drafted") {
    return {id: draft.id, status: "drafted", engine: outcome.engine, errorCategory: null, retryAfterMinutes: null, measurement: outcome.measurement as unknown as Json};
  }
  return {id: draft.id, status: outcome.status, engine: outcome.engine, errorCategory: outcome.detail.slice(0, 120), retryAfterMinutes: null, measurement: null};
}

function failedSettlement(id: string): Parameters<AutoDraftRepository["settle"]>[0] {
  return {id, status: "failed", engine: null, errorCategory: "save_failed", retryAfterMinutes: null, measurement: null};
}

export async function runAutoDraftBatch(input: {
  config: AutoDraftConfig;
  repository: AutoDraftRepository;
  deps: AutoDraftDeps;
}) {
  const queued = await input.repository.enqueue(input.config);
  const claimed = await input.repository.claim(input.config);
  const counts: Record<string, number> = {};
  for (const draft of claimed) {
    if (draft.attempts > MAX_AUTO_DRAFT_ATTEMPTS) {
      // Claimed more times than it may be tried: earlier runs died before
      // settling it, so stop here rather than pay for it again.
      const settlement = failedSettlement(draft.id);
      await input.repository.settle(settlement).catch(() => undefined);
      counts.failed = (counts.failed ?? 0) + 1;
      continue;
    }
    let result: {outcome: AutoDraftOutcome} | {error: unknown};
    if (!draft.address) {
      // The intake's address was redacted before we got to it.
      result = {outcome: {status: "not_found", engine: null, detail: "address no longer held"}};
    } else {
      try {
        result = {outcome: await draftRoofFromAddress(input.deps, draft.address)};
      } catch (error) {
        result = {error};
      }
    }
    let settlement = settlementFor(draft, result);
    try {
      await input.repository.settle(settlement);
    } catch (error) {
      // One draft that can't be saved must not hold up the rest of the batch
      // (or, by being reclaimed first, every later lead).
      console.error(error instanceof Error ? error.message : "Roof auto-draft settle failed");
      settlement = failedSettlement(draft.id);
      try {
        await input.repository.settle(settlement);
      } catch {
        settlement = {...settlement, status: "unsettled"};
      }
    }
    counts[settlement.status] = (counts[settlement.status] ?? 0) + 1;
  }
  return {queued, claimed: claimed.length, counts};
}

export const roofAutoDraftSweeper = inngest.createFunction(
  {
    id: "roof-auto-draft-sweeper",
    name: "Roof auto drafts for ActiveProspect leads",
    triggers: {cron: "*/5 * * * *"},
    concurrency: {limit: 1},
    retries: 1,
  },
  async ({step}) => {
    const read = readAutoDraftConfig(process.env);
    if (!read.ok) return {enabled: false, reason: read.reason};
    const config = read.config;
    // One step for the batch: each draft is settled as soon as it is drawn, so
    // a retry of the step only redoes drafts that were never settled.
    return step.run("draw-batch", async () => {
      const repository = createSupabaseAutoDraftRepository(createServiceClient());
      return runAutoDraftBatch({config, repository, deps: googleAutoDraftDeps(config, repository)});
    });
  },
);
