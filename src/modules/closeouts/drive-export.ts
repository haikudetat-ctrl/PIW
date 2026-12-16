import { JobNimbusProviderError } from "@/modules/jobnimbus/client";
import { detailFacts, storyFacts, type ContentBrief } from "./content";
import type { DriveApi } from "./drive-client";

// Full-size job photos, out of JobNimbus and into one Google Drive folder
// per job, for a person to pick, color correct and watermark. PIW keeps only
// a thumbnail and a 1400px print copy, so the originals are fetched again
// here through the same paced JobNimbus client. Each photo is re-encoded
// once so its EXIF, the GPS position included, never reaches Drive.
//
// Drive is the record of what was exported: every file carries the closeout
// and JobNimbus file ids as app properties, and a repeat run skips whatever
// is already there. Nothing is read back from Drive.

export const EXPORT_BATCH_SIZE = 6;
export const ORIGINALS_FOLDER = "01 Originals";
export const READY_FOLDER = "02 Ready";
export const JOB_CARD_NAME = "Job card.txt";

export const PROPERTY_CLOSEOUT = "piwCloseoutId";
export const PROPERTY_ROLE = "piwRole";
export const PROPERTY_FILE = "piwFileJnid";

export type ExportCloseout = {
  id: string;
  jobNumber: string | null;
  town: string | null;
  completedOn: string | null;
  createdAt: string;
};

export type ExportPhoto = {
  fileJnid: string;
  filename: string | null;
  takenAt: string | null;
  uploadedAt: string | null;
};

export type JobFolders = { jobFolderId: string; originalsFolderId: string; readyFolderId: string };

export type DriveExportDependencies = {
  listReadyPhotos(closeoutId: string): Promise<ExportPhoto[]>;
  download(fileJnid: string): Promise<Uint8Array>;
  prepare(bytes: Uint8Array): Promise<Uint8Array>;
  drive: DriveApi;
};

// Drive accepts almost anything in a name, but these folders get synced to
// laptops, where slashes, colons and the like do not survive.
const safeName = (value: string) =>
  value
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// "2026-11 Plumsted 3890": sorts by month, readable at a glance, and names
// the town only. No street and no homeowner.
export function jobFolderName(closeout: ExportCloseout): string {
  const month = /^(\d{4}-\d{2})/.exec(closeout.completedOn ?? closeout.createdAt)?.[1] ?? "Undated";
  const town = safeName(closeout.town ?? "") || "Job";
  const number = safeName(closeout.jobNumber ?? "") || closeout.id.slice(0, 8);
  return `${month} ${town} ${number}`.slice(0, 120);
}

export const photoNumber = (position: number) => String(position + 1).padStart(3, "0");

// Every export is a JPEG, whatever went in.
export function exportFilename(position: number, filename: string | null): string {
  const base = safeName((filename ?? "").replace(/\.[A-Za-z0-9]{1,5}$/, "")).slice(0, 80) || "photo";
  return `${photoNumber(position)} ${base}.jpg`;
}

// Oldest first, the order the job happened in. The file id breaks ties so a
// photo keeps its number from one run to the next.
export function orderExportPhotos(photos: ExportPhoto[]): ExportPhoto[] {
  return [...photos].sort(
    (a, b) =>
      (a.takenAt ?? a.uploadedAt ?? "").localeCompare(b.takenAt ?? b.uploadedAt ?? "") ||
      a.fileJnid.localeCompare(b.fileJnid),
  );
}

// Finds the job's folders or creates them. Looked up by app property, so a
// folder someone renamed or moved inside the parent is still found.
export async function ensureJobFolders(closeout: ExportCloseout, parentFolderId: string, drive: DriveApi): Promise<JobFolders> {
  const job =
    (await drive.findChild(parentFolderId, { key: PROPERTY_CLOSEOUT, value: closeout.id })) ??
    (await drive.createFolder(parentFolderId, jobFolderName(closeout), { [PROPERTY_CLOSEOUT]: closeout.id }));
  const children = await drive.listChildren(job.id);
  const subfolder = async (role: string, name: string) =>
    children.find((child) => child.appProperties[PROPERTY_ROLE] === role) ??
    (await drive.createFolder(job.id, name, { [PROPERTY_CLOSEOUT]: closeout.id, [PROPERTY_ROLE]: role }));
  const originals = await subfolder("originals", ORIGINALS_FOLDER);
  const ready = await subfolder("ready", READY_FOLDER);
  return { jobFolderId: job.id, originalsFolderId: originals.id, readyFolderId: ready.id };
}

export type ExportBatchResult = { done: boolean; uploaded: number; alreadyThere: number; failed: number };

// One bounded batch, by position, safe to repeat. A transient JobNimbus or
// Drive failure throws so the step is retried; a photo JobNimbus refuses
// outright, or one that will not decode, is counted and passed over.
export async function exportPhotoBatch(
  closeoutId: string,
  originalsFolderId: string,
  batchIndex: number,
  dependencies: DriveExportDependencies,
  batchSize = EXPORT_BATCH_SIZE,
): Promise<ExportBatchResult> {
  const photos = orderExportPhotos(await dependencies.listReadyPhotos(closeoutId));
  const start = batchIndex * batchSize;
  const batch = photos.slice(start, start + batchSize);
  const result: ExportBatchResult = { done: start + batch.length >= photos.length, uploaded: 0, alreadyThere: 0, failed: 0 };
  if (batch.length === 0) return result;

  const exported = new Set(
    (await dependencies.drive.listChildren(originalsFolderId)).map((file) => file.appProperties[PROPERTY_FILE]).filter(Boolean),
  );
  for (const [offset, photo] of batch.entries()) {
    if (exported.has(photo.fileJnid)) {
      result.alreadyThere += 1;
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = await dependencies.prepare(await dependencies.download(photo.fileJnid));
    } catch (error) {
      if (error instanceof JobNimbusProviderError && !error.terminal) throw error;
      result.failed += 1;
      continue;
    }
    await dependencies.drive.uploadFile({
      parentId: originalsFolderId,
      name: exportFilename(start + offset, photo.filename),
      contentType: "image/jpeg",
      bytes,
      appProperties: { [PROPERTY_CLOSEOUT]: closeoutId, [PROPERTY_FILE]: photo.fileJnid },
    });
    result.uploaded += 1;
  }
  return result;
}

// Full size, upright, high quality, and no metadata: sharp drops EXIF unless
// told to keep it, which is what removes the GPS position.
export async function prepareOriginalWithSharp(bytes: Uint8Array): Promise<Uint8Array> {
  const { default: sharp } = await import("sharp");
  const output = await sharp(bytes, { failOn: "error", limitInputPixels: 80_000_000 })
    .rotate()
    .jpeg({ quality: 92, mozjpeg: true })
    .toBuffer();
  return new Uint8Array(output);
}

export type JobCardInput = {
  jobNumber: string | null;
  // Null when the job has no town. The brief is already stripped of the
  // homeowner's name and the street address.
  brief: ContentBrief | null;
  photos: ExportPhoto[];
  pickedFileJnids: readonly string[];
  notCopiedCount: number;
  submitted: boolean;
};

// What the person editing photos needs to know about the job, and nothing
// that identifies the house.
export function jobCardText(input: JobCardInput): string {
  const brief = input.brief;
  const place = brief ? (brief.state ? `${brief.town}, ${brief.state}` : brief.town) : null;
  const title = [input.jobNumber ? `Job ${input.jobNumber}` : "Job", place].filter(Boolean).join(" · ");
  const ordered = orderExportPhotos(input.photos);
  const picks = ordered
    .map((photo, position) => (input.pickedFileJnids.includes(photo.fileJnid) ? photoNumber(position) : null))
    .filter((number): number is string => number !== null);
  const story = brief ? storyFacts(brief) : [];
  const details = brief ? detailFacts(brief) : [];
  const bullets = (lines: string[]) => lines.map((line) => `- ${line}`);

  return [
    title,
    "Roof job photos for marketing",
    "",
    ...(input.submitted
      ? []
      : ["The closeout is still open, so dates and details may change. This card is rewritten when it is submitted.", ""]),
    "The job",
    ...bullets(details.length > 0 ? details : ["No details recorded yet."]),
    "",
    "The story",
    ...bullets(
      story.length > 0
        ? story
        : ["Not written yet. The production manager adds it on the closeout in Rake: why the roof was replaced and what the crew found."],
    ),
    "",
    "The photos",
    ...bullets([
      `${ordered.length} full-size ${ordered.length === 1 ? "photo" : "photos"} in "${ORIGINALS_FOLDER}", numbered in the order they were taken. Location data has been removed.`,
      ...(picks.length > 0 ? [`The production manager's picks: ${picks.join(", ")}.`] : []),
      ...(input.notCopiedCount > 0
        ? [`${input.notCopiedCount} more could not be copied (usually iPhone HEIC files) and are still in JobNimbus.`]
        : []),
    ]),
    "",
    "Using this folder",
    ...bullets([
      `Put finished images in "${READY_FOLDER}".`,
      "Keep house numbers, faces and license plates out of anything published.",
      "The homeowner's name and street address are left off this card on purpose.",
    ]),
    "",
  ].join("\n");
}

// One card per job folder, replaced in place on a later run.
export async function writeJobCard(closeoutId: string, jobFolderId: string, text: string, drive: DriveApi): Promise<void> {
  const bytes = new TextEncoder().encode(text);
  const existing = (await drive.listChildren(jobFolderId)).find((file) => file.appProperties[PROPERTY_ROLE] === "job-card");
  if (existing) {
    await drive.replaceFileContent(existing.id, "text/plain; charset=utf-8", bytes);
    return;
  }
  await drive.uploadFile({
    parentId: jobFolderId,
    name: JOB_CARD_NAME,
    contentType: "text/plain; charset=utf-8",
    bytes,
    appProperties: { [PROPERTY_CLOSEOUT]: closeoutId, [PROPERTY_ROLE]: "job-card" },
  });
}
