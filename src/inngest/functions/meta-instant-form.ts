import "server-only";
import { inngest } from "@/inngest/client";
import { parseServerEnv } from "@/lib/env/server";
import { MetaCrmEventsClient } from "@/modules/marketing/meta-crm-events";
import { SupabaseMetaInstantFormRepository } from "@/modules/marketing/meta-instant-form-repository";
import {
  importInstantFormLeads,
  parseFormIds,
  replaceSeedAudience,
  sendQueuedOutcomes,
} from "@/modules/marketing/meta-instant-form-sync";
import { MetaLeadsClient } from "@/modules/marketing/meta-instant-forms";
import { MetaSeedAudienceClient } from "@/modules/marketing/meta-seed-audience";

// Seed list: three years of quoted, signed and finished JobNimbus customers.
// A quote with no sale counts as $500 so homeowners who got that far still
// weigh more than nobody, and far less than a signed roof.
const SEED_MONTHS = 36;
const SEED_QUOTED_FLOOR_VALUE = 500;

function settings() {
  const environment = parseServerEnv(process.env);
  return {
    token: environment.META_SYSTEM_USER_ACCESS_TOKEN?.trim() ?? "",
    graphApiVersion: environment.META_GRAPH_API_VERSION?.trim() ?? "",
    companyId: environment.META_INSTANT_FORM_COMPANY_ID ?? "",
    importEnabled: environment.META_INSTANT_FORM_IMPORT_ENABLED,
    formIds: parseFormIds(environment.META_INSTANT_FORM_IDS),
    crmEnabled: environment.META_CRM_EVENTS_ENABLED,
    datasetId: environment.META_CRM_DATASET_ID?.trim() ?? "",
    seedEnabled: environment.META_SEED_AUDIENCE_SYNC_ENABLED,
    audienceId: environment.META_SEED_AUDIENCE_ID?.trim() ?? "",
  };
}

/**
 * Every 15 minutes: pull new instant form leads into PIW, then queue and send
 * their funnel stages to Meta. The two halves have separate flags, so leads
 * can land in PIW for a while before anything goes back to Meta.
 */
export const metaInstantFormSync = inngest.createFunction(
  {
    id: "meta-instant-form-sync",
    name: "Meta instant form leads and outcomes",
    triggers: { cron: "TZ=America/New_York 4-59/15 * * * *" },
    concurrency: { limit: 1 },
    retries: 1,
  },
  async ({ step }) => {
    const imported = await step.run("import-form-leads", async () => {
      const config = settings();
      if (!config.importEnabled || !config.token || !config.companyId || !config.formIds.length) {
        return { skipped: "import disabled" as const };
      }
      return importInstantFormLeads({
        companyId: config.companyId,
        formIds: config.formIds,
        source: new MetaLeadsClient({ accessToken: config.token, graphApiVersion: config.graphApiVersion }),
        repository: new SupabaseMetaInstantFormRepository(),
      });
    });

    const outcomes = await step.run("send-outcomes", async () => {
      const config = settings();
      if (!config.crmEnabled || !config.token || !config.companyId || !config.datasetId) {
        return { skipped: "outcomes disabled" as const };
      }
      return sendQueuedOutcomes({
        companyId: config.companyId,
        repository: new SupabaseMetaInstantFormRepository(),
        sender: new MetaCrmEventsClient({
          datasetId: config.datasetId,
          accessToken: config.token,
          graphApiVersion: config.graphApiVersion,
        }),
      });
    });

    return { imported, outcomes };
  },
);

/** Mondays at 5 AM: replace the seed audience with the current JobNimbus customers. */
export const metaSeedAudienceSync = inngest.createFunction(
  {
    id: "meta-seed-audience-sync",
    name: "Meta seed audience from JobNimbus",
    triggers: { cron: "TZ=America/New_York 0 5 * * 1" },
    concurrency: { limit: 1 },
    retries: 1,
  },
  async ({ step }) => step.run("replace-seed-audience", async () => {
    const config = settings();
    if (!config.seedEnabled || !config.token || !config.companyId || !config.audienceId) {
      return { skipped: "seed audience disabled" as const };
    }
    return replaceSeedAudience({
      companyId: config.companyId,
      months: SEED_MONTHS,
      quotedFloorValue: SEED_QUOTED_FLOOR_VALUE,
      repository: new SupabaseMetaInstantFormRepository(),
      audience: new MetaSeedAudienceClient({
        audienceId: config.audienceId,
        accessToken: config.token,
        graphApiVersion: config.graphApiVersion,
      }),
    });
  }),
);
