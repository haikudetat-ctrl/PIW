// Settings for the roof auto-draft worker, read from the environment. The
// worker does nothing unless every required setting is present:
//   ROOF_AUTO_DRAFTS_ENABLED=true
//   ROOF_AUTO_DRAFTS_START_AT  ISO time; only LeadConduit intakes on or after it are drawn
//   ROOF_MEASURE_GOOGLE_API_KEY  the measuring page's Google key (geocode + Solar)
//   ACCESS_ROUTE_COMPANY_ID   the company LeadConduit intakes belong to
// Optional:
//   ROOF_AUTO_DRAFTS_DAILY_LIMIT  new drafts started per 24 hours (default 80)
//   ROOF_AUTO_DRAFTS_STATES       comma-separated states to draw (default NJ)

type Environment = Record<string, string | undefined>;

export type AutoDraftConfig = {
  companyId: string;
  apiKey: string;
  startAt: string;
  dailyLimit: number;
  batchSize: number;
  states: string[];
};

export const AUTO_DRAFT_BATCH_SIZE = 10;
const DEFAULT_DAILY_LIMIT = 80;
const MAX_DAILY_LIMIT = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AutoDraftConfigResult = {ok: true; config: AutoDraftConfig} | {ok: false; reason: string};

export function readAutoDraftConfig(environment: Environment): AutoDraftConfigResult {
  if (environment.ROOF_AUTO_DRAFTS_ENABLED !== "true") return {ok: false, reason: "disabled"};
  const startAt = environment.ROOF_AUTO_DRAFTS_START_AT?.trim();
  if (!startAt || Number.isNaN(Date.parse(startAt))) return {ok: false, reason: "ROOF_AUTO_DRAFTS_START_AT missing or not a date"};
  const apiKey = environment.ROOF_MEASURE_GOOGLE_API_KEY?.trim();
  if (!apiKey) return {ok: false, reason: "ROOF_MEASURE_GOOGLE_API_KEY missing"};
  const companyId = environment.ACCESS_ROUTE_COMPANY_ID?.trim();
  if (!companyId || !UUID.test(companyId)) return {ok: false, reason: "ACCESS_ROUTE_COMPANY_ID missing"};

  const rawLimit = environment.ROOF_AUTO_DRAFTS_DAILY_LIMIT?.trim();
  const parsedLimit = rawLimit ? Number(rawLimit) : DEFAULT_DAILY_LIMIT;
  const dailyLimit = Number.isInteger(parsedLimit) && parsedLimit >= 0 ? Math.min(parsedLimit, MAX_DAILY_LIMIT) : DEFAULT_DAILY_LIMIT;

  const states = (environment.ROOF_AUTO_DRAFTS_STATES ?? "NJ")
    .split(",")
    .map((value) => value.trim().toUpperCase())
    .filter((value) => /^[A-Z]{2}$/.test(value));

  return {
    ok: true,
    config: {
      companyId,
      apiKey,
      startAt: new Date(startAt).toISOString(),
      dailyLimit,
      batchSize: AUTO_DRAFT_BATCH_SIZE,
      states: states.length > 0 ? states : ["NJ"],
    },
  };
}

/** Wait before retrying a draft that hit a provider or network error. */
export function retryDelayMinutes(attempts: number) {
  return 15 * Math.max(1, attempts);
}

export const MAX_AUTO_DRAFT_ATTEMPTS = 3;
