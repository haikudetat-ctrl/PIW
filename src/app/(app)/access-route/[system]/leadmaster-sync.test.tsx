import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { LeadMasterUploadState } from "./leadmaster-upload-state";

vi.mock("./leadmaster-upload-actions", () => ({ uploadLeadMasterExport: vi.fn() }));

const { LeadMasterSync, importSyncedCsv } = await import("./leadmaster-sync");

describe("LeadMaster sync receiver", () => {
  it("imports a large sync in parts and adds up the results", async () => {
    const rows = Array.from({ length: 30_000 }, (_, index) => `${index},12/1/2026,60955${String(index).padStart(5, "0")}`);
    const csv = ["Record ID,Entered,Phone", ...rows].join("\n");
    const upload = vi.fn(async (_previous: LeadMasterUploadState, form: FormData): Promise<LeadMasterUploadState> => {
      const lines = (await (form.get("file") as File).text()).split("\n").length - 1;
      return { status: "succeeded", written: lines, totalRows: lines, skippedMissingPhone: 0, skippedMissingDate: 0 };
    });
    const parts: number[] = [];
    const result = await importSyncedCsv(csv, upload, (part) => parts.push(part));
    expect(upload.mock.calls.length).toBeGreaterThan(1);
    expect(parts).toEqual(upload.mock.calls.map((_, index) => index + 1));
    expect(result).toEqual({ status: "done", written: 30_000, totalRows: 30_000, skipped: 0 });
  });

  it("stops at the first part that fails and says what was saved", async () => {
    const csv = ["Record ID,Entered,Phone", "1,12/1/2026,6095550101"].join("\n");
    const upload = vi.fn(async (): Promise<LeadMasterUploadState> => ({ status: "failed", message: "Only managers and admins can upload LeadMaster records." }));
    expect(await importSyncedCsv(csv, upload, () => undefined)).toEqual({
      status: "failed",
      message: "Only managers and admins can upload LeadMaster records.",
    });
  });

  it("offers the Sync to Rake bookmarklet for this Rake", async () => {
    render(<LeadMasterSync upload={vi.fn()} />);
    const link = screen.getByTestId("leadmaster-bookmarklet");
    await waitFor(() => expect(link.getAttribute("href")).toMatch(/^javascript:/));
    expect(decodeURIComponent(link.getAttribute("href")!)).toContain(`${window.location.origin}/access-route/leadmaster`);
    const changes = screen.getByTestId("leadmaster-bookmarklet-changes");
    expect(changes).toHaveTextContent("Sync changes (48 hours)");
    await waitFor(() => expect(decodeURIComponent(changes.getAttribute("href") ?? "")).toContain('"cboEdited":"last 48 hours"'));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
