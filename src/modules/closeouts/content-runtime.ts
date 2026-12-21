import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parsePrefill } from "@/domain/closeouts";
import type { Database } from "@/lib/database.types";
import {
  buildContentBrief,
  generateContentDrafts,
  readModelConfig,
  type BriefInput,
  type FetchLike,
} from "./content";

type Db = SupabaseClient<Database>;
type Environment = Record<string, string | undefined>;
type CloseoutRow = Database["public"]["Tables"]["job_closeouts"]["Row"];

export type ContentOutcome = "drafted" | "skipped_no_town";

export function briefInputFromCloseout(
  closeout: CloseoutRow,
  companyName: string | null,
  settings: {
    content_voice: string | null;
    content_call_to_action: string | null;
    content_link: string | null;
    content_company_facts: string | null;
  } | null,
): BriefInput {
  const prefill = parsePrefill(closeout.prefill);
  return {
    companyName,
    job: {
      city: prefill.job.city ?? null,
      state: prefill.job.state ?? null,
      jobType: prefill.job.job_type ?? null,
      shingleLine: prefill.job.shingle_line ?? null,
      addressLine1: prefill.job.address_line1 ?? null,
      customerName: prefill.job.customer_name ?? null,
      salesRepName: prefill.job.sales_rep_name ?? null,
    },
    closeout: {
      squaresInstalled: closeout.squares_installed === null ? null : Number(closeout.squares_installed),
      installStartedOn: closeout.install_started_on,
      installCompletedOn: closeout.install_completed_on,
      layersRemoved: closeout.layers_removed,
      deckingSheetsReplaced: closeout.decking_sheets_replaced,
      featureNote: closeout.feature_note,
      replacementReason: closeout.replacement_reason,
      crewFindings: closeout.crew_findings,
      homeownerName: closeout.homeowner_name,
      selectedPhotoCount: closeout.selected_photo_jnids.length,
    },
    roofrPitch12: prefill.roofr?.pitch_12 ?? null,
    settings: settings
      ? {
          voice: settings.content_voice,
          callToAction: settings.content_call_to_action,
          link: settings.content_link,
          companyFacts: settings.content_company_facts,
        }
      : null,
  };
}

// Drafts the marketing pieces for one claimed closeout and marks it
// done. The claim only hands out submitted closeouts whose homeowner did not
// decline photos; this checks again so a closeout that changed since is
// never drafted.
export async function draftCloseoutContent(
  database: Db,
  closeout: CloseoutRow,
  environment: Environment,
  fetchFn?: FetchLike,
): Promise<ContentOutcome> {
  if (closeout.status !== "submitted" || closeout.photo_release === "declined") {
    throw new Error("Closeout is not cleared for marketing drafts");
  }
  const [companyResult, settingsResult] = await Promise.all([
    database.from("companies").select("name").eq("id", closeout.company_id).maybeSingle(),
    database
      .from("job_closeout_settings")
      .select("content_voice, content_call_to_action, content_link, content_company_facts")
      .eq("company_id", closeout.company_id)
      .maybeSingle(),
  ]);
  if (companyResult.error) throw new Error("Company lookup failed", { cause: companyResult.error });
  if (settingsResult.error) throw new Error("Closeout settings lookup failed", { cause: settingsResult.error });

  const built = buildContentBrief(briefInputFromCloseout(closeout, companyResult.data?.name ?? null, settingsResult.data));
  const finish = async (detail: string | null) => {
    const { error } = await database
      .from("job_closeouts")
      .update({ content_drafted_at: new Date().toISOString(), content_claimed_until: null, content_error: detail })
      .eq("id", closeout.id);
    if (error) throw new Error("Closeout content status update failed", { cause: error });
  };
  if (!built) {
    await finish("No town on the job, so nothing was drafted.");
    return "skipped_no_town";
  }

  const generated = await generateContentDrafts(built.brief, built.privateTerms, {
    model: readModelConfig(environment),
    fetchFn,
  });
  // A second run must not overwrite wording a person has already edited.
  const { error } = await database.from("job_closeout_content_drafts").upsert(
    generated.drafts.map((draft) => ({
      company_id: closeout.company_id,
      closeout_id: closeout.id,
      channel: draft.channel,
      title: draft.title,
      body: draft.body,
      meta_description: draft.metaDescription,
      slug: draft.slug,
      image_alt_text: draft.imageAltText,
      source: draft.source,
      model: draft.model,
    })),
    { onConflict: "closeout_id,channel", ignoreDuplicates: true },
  );
  if (error) throw new Error("Closeout content draft write failed", { cause: error });
  await finish(generated.notes.length > 0 ? generated.notes.join(" ").slice(0, 500) : null);
  return "drafted";
}

export async function failCloseoutContent(database: Db, closeoutId: string, detail: string) {
  const { error } = await database
    .from("job_closeouts")
    .update({ content_error: detail.slice(0, 500) })
    .eq("id", closeoutId);
  if (error) throw new Error("Closeout content failure update failed", { cause: error });
}
