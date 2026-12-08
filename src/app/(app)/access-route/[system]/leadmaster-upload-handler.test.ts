import { describe, expect, it, vi } from "vitest";
import type { MyAccess } from "@/lib/auth/access";
import { LeadMasterExportError } from "@/modules/access-route/leadmaster-export";
import { createLeadMasterUploadHandler } from "./leadmaster-upload-handler";
import { idleLeadMasterUploadState } from "./leadmaster-upload-state";

const MANAGER: MyAccess = {
  userId: "u",
  companyId: "00000000-0000-4000-8000-000000000001",
  displayName: "Synthetic Manager",
  role: "manager",
  isPlatformAdmin: false,
};

function form(file?: File) {
  const data = new FormData();
  if (file) data.set("file", file);
  return data;
}

function csv(text: string) {
  return new File([text], "leadmaster.csv", { type: "text/csv" });
}

function setup(access: MyAccess | null = MANAGER) {
  const importExport = vi.fn(async () => ({ totalRows: 3, written: 2, skipped: { missingPhone: 1, missingDate: 0 } }));
  const revalidate = vi.fn();
  const handler = createLeadMasterUploadHandler({ getAccess: async () => access, importExport, revalidate });
  return { handler, importExport, revalidate };
}

describe("LeadMaster upload", () => {
  it("imports the file into the uploader's own company", async () => {
    const { handler, importExport, revalidate } = setup();
    const state = await handler(idleLeadMasterUploadState, form(csv("Entered,Phone\n12/1/2026,6095550101")));
    expect(importExport).toHaveBeenCalledWith({ text: "Entered,Phone\n12/1/2026,6095550101", companyId: MANAGER.companyId });
    expect(revalidate).toHaveBeenCalled();
    expect(state).toEqual({
      status: "succeeded",
      written: 2,
      totalRows: 3,
      skippedMissingPhone: 1,
      skippedMissingDate: 0,
    });
  });

  it("is for managers and above", async () => {
    const { handler, importExport } = setup({ ...MANAGER, role: "employee" });
    const state = await handler(idleLeadMasterUploadState, form(csv("x")));
    expect(state.status).toBe("failed");
    expect(importExport).not.toHaveBeenCalled();
    expect((await setup(null).handler(idleLeadMasterUploadState, form(csv("x")))).status).toBe("failed");
  });

  it("asks for a file and refuses one that is too large", async () => {
    const { handler, importExport } = setup();
    expect((await handler(idleLeadMasterUploadState, form())).message).toMatch(/Choose the \.csv file/);
    const big = csv("x".repeat(951 * 1024));
    expect((await handler(idleLeadMasterUploadState, form(big))).message).toMatch(/over 950 KB/);
    expect(importExport).not.toHaveBeenCalled();
  });

  it("explains a file without the needed columns", async () => {
    const { handler, importExport } = setup();
    importExport.mockRejectedValueOnce(new LeadMasterExportError("missing_columns"));
    const state = await handler(idleLeadMasterUploadState, form(csv("Contact\nA")));
    expect(state).toEqual({
      status: "failed",
      message: "That file needs at least the Entered and Phone columns from LeadMaster's search results.",
    });
  });
});
