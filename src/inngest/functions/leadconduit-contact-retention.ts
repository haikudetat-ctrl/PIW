import "server-only";
import { inngest } from "@/inngest/client";
import { parseServerEnv } from "@/lib/env/server";
import { createServiceClient } from "@/lib/supabase/service";
import { redactExpiredLeadConduitContacts } from "@/modules/access-route/leadconduit-retention";
import { purgeRoofAutoDrafts } from "@/modules/roof-measure/auto-draft-retention";

// The LeadConduit receiver binds every checkpoint to ACCESS_ROUTE_COMPANY_ID,
// so that is the only company holding checkpoint contact details.
export const leadConduitContactRetention = inngest.createFunction(
  {
    id: "leadconduit-contact-retention",
    name: "LeadConduit contact retention",
    triggers: { cron: "TZ=America/New_York 7 3 * * *" },
    retries: 2,
  },
  async ({ step }) => {
    const redaction = await step.run("redact-expired-contacts", async () => {
      const companyId = parseServerEnv(process.env).ACCESS_ROUTE_COMPANY_ID;
      if (!companyId) return { redacted: 0, skipped: "no company bound" };
      return { redacted: await redactExpiredLeadConduitContacts(createServiceClient(), companyId) };
    });
    // Unreviewed roof auto drafts go with their lead's redacted address.
    const autoDrafts = await step.run("purge-roof-auto-drafts", async () => {
      const companyId = parseServerEnv(process.env).ACCESS_ROUTE_COMPANY_ID;
      if (!companyId) return { purged: 0, skipped: "no company bound" };
      return purgeRoofAutoDrafts(createServiceClient(), companyId);
    });
    return { ...redaction, autoDrafts };
  },
);
