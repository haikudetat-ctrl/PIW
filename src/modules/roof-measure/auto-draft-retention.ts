import type {SupabaseClient} from "@supabase/supabase-js";
import type {Database} from "@/lib/database.types";

// Deletes unreviewed roof auto drafts whose LeadConduit address has been
// redacted, and clears Google Solar responses from auto drafts older than 30
// days (purge_roof_auto_drafts). Until the roof_auto_drafts migration is
// applied the function doesn't exist; that is reported, not thrown, so the
// contact redaction it runs beside keeps working.

const MISSING_FUNCTION_CODES = new Set(["PGRST202", "42883"]);

export async function purgeRoofAutoDrafts(
  database: SupabaseClient<Database>,
  companyId: string,
): Promise<{purged: number; skipped?: string}> {
  const {data, error} = await database.rpc("purge_roof_auto_drafts", {p_company_id: companyId});
  if (error && MISSING_FUNCTION_CODES.has(error.code)) return {purged: 0, skipped: "roof auto drafts not installed"};
  if (error) throw new Error("Roof auto-draft purge failed", {cause: error});
  return {purged: data ?? 0};
}
