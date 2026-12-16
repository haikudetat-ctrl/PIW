// @vitest-environment node
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { JobNimbusProviderError } from "@/modules/jobnimbus/client";
import type { ContentBrief } from "./content";
import type { DriveApi, DriveFile } from "./drive-client";
import {
  ensureJobFolders,
  exportFilename,
  exportPhotoBatch,
  jobCardText,
  jobFolderName,
  orderExportPhotos,
  prepareOriginalWithSharp,
  PROPERTY_FILE,
  PROPERTY_ROLE,
  writeJobCard,
  type DriveExportDependencies,
  type ExportPhoto,
} from "./drive-export";

const closeout = { id: "closeout-1", jobNumber: "3890", town: "Plumsted", completedOn: "2026-11-30", createdAt: "2026-12-08T15:00:00Z" };

function photo(index: number, overrides: Partial<ExportPhoto> = {}): ExportPhoto {
  return {
    fileJnid: `file-${index}`,
    filename: `IMG_${index}.jpeg`,
    takenAt: `2026-11-30T${String(8 + index).padStart(2, "0")}:00:00Z`,
    uploadedAt: "2026-12-01T12:00:00Z",
    ...overrides,
  };
}

// An in-memory Drive: enough to prove folders and files are found again
// rather than created twice.
function fakeDrive() {
  const files: (DriveFile & { parentId: string; bytes?: Uint8Array })[] = [];
  let nextId = 1;
  const add = (parentId: string, name: string, appProperties: Record<string, string>, bytes?: Uint8Array) => {
    const file = { id: `drive-${nextId++}`, name, appProperties, parentId, bytes };
    files.push(file);
    return file;
  };
  const drive: DriveApi = {
    findChild: async (parentId, property) =>
      files.find((file) => file.parentId === parentId && file.appProperties[property.key] === property.value) ?? null,
    createFolder: async (parentId, name, appProperties) => add(parentId, name, appProperties),
    listChildren: async (parentId) => files.filter((file) => file.parentId === parentId),
    uploadFile: async (input) => add(input.parentId, input.name, input.appProperties, input.bytes),
    replaceFileContent: async (fileId, _contentType, bytes) => {
      const file = files.find((candidate) => candidate.id === fileId);
      if (file) file.bytes = bytes;
    },
  };
  return { drive, files };
}

function fakeDependencies(photos: ExportPhoto[], options: { download?: DriveExportDependencies["download"] } = {}) {
  const { drive, files } = fakeDrive();
  const downloads: string[] = [];
  const dependencies: DriveExportDependencies = {
    listReadyPhotos: async () => photos,
    download: async (fileJnid) => {
      downloads.push(fileJnid);
      return options.download ? options.download(fileJnid) : new Uint8Array([1, 2, 3]);
    },
    prepare: async (bytes) => bytes,
    drive,
  };
  return { dependencies, files, downloads };
}

describe("names", () => {
  it("names the job folder by month, town and job number", () => {
    expect(jobFolderName(closeout)).toBe("2026-11 Plumsted 3890");
  });

  it("falls back to the start month and the closeout id when the job is thin", () => {
    expect(jobFolderName({ id: "abcdef1234", jobNumber: null, town: null, completedOn: null, createdAt: "2026-12-08T15:00:00Z" })).toBe(
      "2026-12 Job abcdef12",
    );
  });

  it("keeps characters that break synced folders out of names", () => {
    expect(jobFolderName({ ...closeout, town: 'Egg Harbor/Twp: "North"' })).toBe("2026-11 Egg Harbor Twp North 3890");
    expect(exportFilename(0, "crew/photo:1.HEIC")).toBe("001 crew photo 1.jpg");
  });

  it("numbers photos and always ends in .jpg", () => {
    expect(exportFilename(11, "IMG_4410.PNG")).toBe("012 IMG_4410.jpg");
    expect(exportFilename(2, null)).toBe("003 photo.jpg");
  });

  it("orders photos oldest first with a stable tie-break", () => {
    const ordered = orderExportPhotos([
      photo(2),
      photo(9, { takenAt: null, uploadedAt: "2026-11-29T09:00:00Z" }),
      photo(1, { fileJnid: "b", takenAt: "2026-11-30T08:00:00Z" }),
      photo(1, { fileJnid: "a", takenAt: "2026-11-30T08:00:00Z" }),
    ]);
    expect(ordered.map((item) => item.fileJnid)).toEqual(["file-9", "a", "b", "file-2"]);
  });
});

describe("ensureJobFolders", () => {
  it("creates the job folder with its two subfolders once", async () => {
    const { drive, files } = fakeDrive();
    const first = await ensureJobFolders(closeout, "parent", drive);
    const second = await ensureJobFolders(closeout, "parent", drive);
    expect(second).toEqual(first);
    expect(files.map((file) => file.name)).toEqual(["2026-11 Plumsted 3890", "01 Originals", "02 Ready"]);
  });

  it("finds a job folder someone renamed", async () => {
    const { drive, files } = fakeDrive();
    const first = await ensureJobFolders(closeout, "parent", drive);
    files[0].name = "Plumsted hero job";
    expect((await ensureJobFolders({ ...closeout, town: "Plumsted Township" }, "parent", drive)).jobFolderId).toBe(first.jobFolderId);
    expect(files).toHaveLength(3);
  });
});

describe("exportPhotoBatch", () => {
  it("uploads a batch in order and reports when more remain", async () => {
    const { dependencies, files } = fakeDependencies([photo(3), photo(1), photo(2)]);
    const result = await exportPhotoBatch("closeout-1", "originals", 0, dependencies, 2);
    expect(result).toEqual({ done: false, uploaded: 2, alreadyThere: 0, failed: 0 });
    expect(files.map((file) => file.name)).toEqual(["001 IMG_1.jpg", "002 IMG_2.jpg"]);
    expect(files[0].appProperties[PROPERTY_FILE]).toBe("file-1");

    const last = await exportPhotoBatch("closeout-1", "originals", 1, dependencies, 2);
    expect(last).toEqual({ done: true, uploaded: 1, alreadyThere: 0, failed: 0 });
    expect(files.at(-1)?.name).toBe("003 IMG_3.jpg");
  });

  it("skips photos already in Drive without downloading them again", async () => {
    const { dependencies, files, downloads } = fakeDependencies([photo(1), photo(2)]);
    await exportPhotoBatch("closeout-1", "originals", 0, dependencies);
    const repeat = await exportPhotoBatch("closeout-1", "originals", 0, dependencies);
    expect(repeat).toEqual({ done: true, uploaded: 0, alreadyThere: 2, failed: 0 });
    expect(files).toHaveLength(2);
    expect(downloads).toEqual(["file-1", "file-2"]);
  });

  it("passes over a photo JobNimbus refuses and keeps going", async () => {
    const { dependencies, files } = fakeDependencies([photo(1), photo(2)], {
      download: async (fileJnid) => {
        if (fileJnid === "file-1") {
          throw new JobNimbusProviderError("gone", { terminal: true, status: 404, code: "http" });
        }
        return new Uint8Array([1]);
      },
    });
    const result = await exportPhotoBatch("closeout-1", "originals", 0, dependencies);
    expect(result).toEqual({ done: true, uploaded: 1, alreadyThere: 0, failed: 1 });
    expect(files.map((file) => file.name)).toEqual(["002 IMG_2.jpg"]);
  });

  it("throws on a transient JobNimbus failure so the step is retried", async () => {
    const { dependencies } = fakeDependencies([photo(1)], {
      download: async () => {
        throw new JobNimbusProviderError("busy", { terminal: false, status: 429, code: "http" });
      },
    });
    await expect(exportPhotoBatch("closeout-1", "originals", 0, dependencies)).rejects.toThrow("busy");
  });

  it("is done at once when there is nothing to export", async () => {
    const { dependencies } = fakeDependencies([]);
    expect(await exportPhotoBatch("closeout-1", "originals", 0, dependencies)).toEqual({ done: true, uploaded: 0, alreadyThere: 0, failed: 0 });
  });
});

describe("prepareOriginalWithSharp", () => {
  it("keeps the full size and drops the location data", async () => {
    const source = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: { r: 90, g: 110, b: 130 } } })
      .withExif({ IFD3: { GPSLatitudeRef: "N", GPSLatitude: "39/1 57/1 0/1", GPSLongitudeRef: "W", GPSLongitude: "74/1 12/1 0/1" } })
      .jpeg()
      .toBuffer();
    expect((await sharp(source).metadata()).exif).toBeDefined();

    const output = await prepareOriginalWithSharp(new Uint8Array(source));
    const metadata = await sharp(output).metadata();
    expect(metadata.format).toBe("jpeg");
    expect([metadata.width, metadata.height]).toEqual([3000, 2000]);
    expect(metadata.exif).toBeUndefined();
  });
});

describe("job card", () => {
  const brief: ContentBrief = {
    companyName: "AllSeason Solar",
    town: "Plumsted",
    state: "NJ",
    jobType: "Roof Only",
    shingleLine: "Landmark",
    squares: 26.02,
    pitch12: 4,
    installStartedOn: "2026-11-30",
    installCompletedOn: "2026-11-30",
    layersRemoved: 1,
    deckingSheetsReplaced: 5,
    featureNote: null,
    replacementReason: "Roof was old. 20+ years.",
    crewFindings: "A few pieces of rotted plywood. Replaced.",
    companyFacts: [],
    photoCount: 1,
    voice: "",
    callToAction: "Get My Free Roof Estimate",
    link: null,
  };

  it("gives the editor the job, the story and the picks", () => {
    const text = jobCardText({
      jobNumber: "3890",
      brief,
      photos: [photo(2), photo(1), photo(3)],
      pickedFileJnids: ["file-3", "file-1"],
      notCopiedCount: 2,
      submitted: true,
    });
    expect(text).toContain("Job 3890 · Plumsted, NJ");
    expect(text).toContain("- Finished in November 2026.");
    expect(text).toContain("- Why the roof was replaced: Roof was old. 20+ years.");
    expect(text).toContain('3 full-size photos in "01 Originals"');
    expect(text).toContain("The production manager's picks: 001, 003.");
    expect(text).toContain("2 more could not be copied");
    expect(text).not.toContain("still open");
  });

  it("says so when the closeout is open and the story is missing", () => {
    const text = jobCardText({
      jobNumber: null,
      brief: { ...brief, replacementReason: null, crewFindings: null, deckingSheetsReplaced: null },
      photos: [photo(1)],
      pickedFileJnids: [],
      notCopiedCount: 0,
      submitted: false,
    });
    expect(text).toContain("The closeout is still open");
    expect(text).toContain("- Not written yet.");
    expect(text).toContain('1 full-size photo in "01 Originals"');
    expect(text).not.toContain("picks");
  });

  it("still writes a card for a job with no town", () => {
    const text = jobCardText({ jobNumber: "12", brief: null, photos: [], pickedFileJnids: [], notCopiedCount: 0, submitted: true });
    expect(text.split("\n")[0]).toBe("Job 12");
    expect(text).toContain("- No details recorded yet.");
  });

  it("writes the card once and replaces it afterwards", async () => {
    const { drive, files } = fakeDrive();
    await writeJobCard("closeout-1", "job-folder", "first", drive);
    await writeJobCard("closeout-1", "job-folder", "second", drive);
    expect(files).toHaveLength(1);
    expect(files[0].appProperties[PROPERTY_ROLE]).toBe("job-card");
    expect(new TextDecoder().decode(files[0].bytes)).toBe("second");
  });
});
