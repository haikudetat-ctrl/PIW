"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createServerClient } from "@/lib/supabase/server";

const DRAFT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Maps the accept function's error to the notice shown on the Lead review tab. */
export async function acceptNoticeFor(error: { code?: string } | null, linked: boolean): Promise<string> {
  if (!error) return linked ? "linked" : "accepted";
  if (error.code === "22023") return "missing_contact";
  if (error.code === "23505") return "duplicate_phone";
  return "failed";
}

// Turns an auto-drafted ActiveProspect lead into a Rake lead (or links the
// lead that already has its phone number), then returns to the review tab.
export async function acceptRoofReviewLead(draftId: string) {
  if (!DRAFT_ID.test(draftId)) redirect("/?tab=lead-review&notice=failed");
  const supabase = await createServerClient();
  const { data: leadId, error } = await supabase.rpc("accept_roof_auto_draft_lead", { p_draft_id: draftId });
  let linked = false;
  if (!error && leadId) {
    // A lead that didn't come from LeadConduit was already in Rake with this phone.
    const { data: lead } = await supabase.from("leads").select("source_system").eq("id", leadId).maybeSingle();
    linked = lead?.source_system !== "leadconduit";
  }
  const notice = await acceptNoticeFor(error, linked);
  revalidatePath("/");
  redirect(`/?tab=lead-review&notice=${notice}`);
}
