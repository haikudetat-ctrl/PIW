import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parsePrefill } from "@/domain/closeouts";
import type { Database } from "@/lib/database.types";
import type { JobNimbusClient } from "@/modules/jobnimbus/client";
import { buildContentBrief } from "./content";
import { briefInputFromCloseout } from "./content-runtime";
import { createDriveClient, DriveError, readDriveCredentials, type DriveApi } from "./drive-client";
import {
  ensureJobFolders,
  jobCardText,
  prepareOriginalWithSharp,
  writeJobCard,
  type DriveExportDependencies,
  type ExportCloseout,
  type ExportPhoto,
  type JobFolders,
} from "./drive-export";

type Db = SupabaseClient<Database>;
type Environment = Record<string, string | undefined>;
type CloseoutRow = Database["public"]["Tables"]["job_closeouts"]["Row"];

// Off unless CLOSEOUT_DRIVE_EXPORT_ENABLED is true, and a company is only
// exported once job_closeout_settings.drive_parent_folder_id is set.
export function closeoutDriveExportEnabled(environment: Environment = process.env): boolean {
  return environment.JOB_CLOSEOUTS_ENABLED === "true" && environment.CLOSEOUT_DRIVE_EXPORT_ENABLED === "true";
}

export const driveFolderUrl = (folderId: string) => `https://drive.google.com/drive/folders/${encodeURIComponent(folderId)}`;

export function createCloseoutDriveClient(environment: Environment): DriveApi {
  const credentials = readDriveCredentials(environment);
  if (!credentials) {
    throw new DriveError("Google Drive is switched on but no Drive credentials are set.", { terminal: true });
  }
  return createDriveClient(credentials);
}

export function exportCloseoutFromRow(row: CloseoutRow): ExportCloseout {
  const job = parsePrefill(row.prefill).job;
  return {
    id: row.id,
    jobNumber: job.number ?? null,
    town: job.city ?? null,
    completedOn: row.install_completed_on,
    createdAt: row.created_at,
  };
}

async function listPhotos(database: Db, closeoutId: string) {
  const { data, error } = await database
    .from("job_closeout_photos")
    .select("file_jnid, filename, taken_at, uploaded_at, outcome")
    .eq("closeout_id", closeoutId);
  if (error) throw new Error("Closeout photo listing failed", { cause: error });
  return data ?? [];
}

const toExportPhoto = (row: { file_jnid: string; filename: string | null; taken_at: string | null; uploaded_at: string | null }): ExportPhoto => ({
  fileJnid: row.file_jnid,
  filename: row.filename,
  takenAt: row.taken_at,
  uploadedAt: row.uploaded_at,
});

export function createDriveExportDependencies(database: Db, client: JobNimbusClient, drive: DriveApi): DriveExportDependencies {
  return {
    async listReadyPhotos(closeoutId) {
      return (await listPhotos(database, closeoutId)).filter((row) => row.outcome === "ready").map(toExportPhoto);
    },
    async download(fileJnid) {
      return (await client.downloadFile(fileJnid)).bytes;
    },
    prepare: prepareOriginalWithSharp,
    drive,
  };
}

// Finds or creates the job's folders and remembers the job folder on the
// closeout, so the closeout page can link to it while photos are copying.
export async function prepareDriveFolders(database: Db, closeout: CloseoutRow, drive: DriveApi): Promise<JobFolders> {
  const { data: settings, error } = await database
    .from("job_closeout_settings")
    .select("drive_parent_folder_id")
    .eq("company_id", closeout.company_id)
    .maybeSingle();
  if (error) throw new Error("Closeout settings lookup failed", { cause: error });
  if (!settings?.drive_parent_folder_id) {
    throw new DriveError("No Google Drive folder is set for this company.", { terminal: true });
  }
  const folders = await ensureJobFolders(exportCloseoutFromRow(closeout), settings.drive_parent_folder_id, drive);
  const { error: updateError } = await database
    .from("job_closeouts")
    .update({ drive_folder_id: folders.jobFolderId })
    .eq("id", closeout.id);
  if (updateError) throw new Error("Closeout Drive folder update failed", { cause: updateError });
  return folders;
}

// Writes the job card and marks the export done. The attempt count goes back
// to zero so the one refresh after submission gets its own three tries.
export async function finishDriveExport(database: Db, closeout: CloseoutRow, folders: JobFolders, drive: DriveApi): Promise<void> {
  const [companyResult, settingsResult, photos] = await Promise.all([
    database.from("companies").select("name").eq("id", closeout.company_id).maybeSingle(),
    database
      .from("job_closeout_settings")
      .select("content_voice, content_call_to_action, content_link, content_company_facts")
      .eq("company_id", closeout.company_id)
      .maybeSingle(),
    listPhotos(database, closeout.id),
  ]);
  if (companyResult.error) throw new Error("Company lookup failed", { cause: companyResult.error });
  if (settingsResult.error) throw new Error("Closeout settings lookup failed", { cause: settingsResult.error });

  const built = buildContentBrief(briefInputFromCloseout(closeout, companyResult.data?.name ?? null, settingsResult.data));
  const text = jobCardText({
    jobNumber: parsePrefill(closeout.prefill).job.number ?? null,
    brief: built?.brief ?? null,
    photos: photos.filter((row) => row.outcome === "ready").map(toExportPhoto),
    pickedFileJnids: closeout.selected_photo_jnids,
    notCopiedCount: photos.filter((row) => row.outcome !== "ready").length,
    submitted: closeout.status === "submitted",
  });
  await writeJobCard(closeout.id, folders.jobFolderId, text, drive);

  const { error } = await database
    .from("job_closeouts")
    .update({
      drive_exported_at: new Date().toISOString(),
      drive_attempts: 0,
      drive_claimed_until: null,
      drive_error: null,
    })
    .eq("id", closeout.id);
  if (error) throw new Error("Closeout Drive status update failed", { cause: error });
}

// Records why an export failed. The claim hands the closeout out twice
// more; a setup problem (no credentials, folder not shared, no storage)
// fails the same way each time and then waits for a person.
export async function failDriveExport(database: Db, closeoutId: string, detail: string): Promise<void> {
  const { error } = await database
    .from("job_closeouts")
    .update({ drive_error: detail.slice(0, 500) })
    .eq("id", closeoutId);
  if (error) throw new Error("Closeout Drive failure update failed", { cause: error });
}
