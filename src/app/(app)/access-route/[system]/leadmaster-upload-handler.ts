import { hasRole, type MyAccess } from "@/lib/auth/access";
import {
  LEADMASTER_EXPORT_MAX_BYTES,
  LeadMasterExportError,
  type LeadMasterImportSummary,
} from "@/modules/access-route/leadmaster-export";
import type { LeadMasterUploadState } from "./leadmaster-upload-state";

const EXPORT_ERRORS: Record<LeadMasterExportError["reason"], string> = {
  empty: "That file has no LeadMaster rows in it.",
  missing_columns: "That file needs at least the Entered and Phone columns from LeadMaster's search results.",
  too_many_rows: "That file has too many rows. Download a shorter date range and upload each part.",
};

export function createLeadMasterUploadHandler(dependencies: {
  getAccess: () => Promise<MyAccess | null>;
  importExport: (input: { text: string; companyId: string }) => Promise<LeadMasterImportSummary>;
  revalidate: () => void;
}) {
  return async function uploadLeadMasterExport(
    previous: LeadMasterUploadState,
    formData: FormData,
  ): Promise<LeadMasterUploadState> {
    void previous;
    const access = await dependencies.getAccess();
    if (!access || !hasRole(access, "manager")) {
      return { status: "failed", message: "Only managers and admins can upload LeadMaster records." };
    }
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) {
      return { status: "failed", message: "Choose the .csv file LeadMaster downloaded." };
    }
    if (file.size > LEADMASTER_EXPORT_MAX_BYTES) {
      return { status: "failed", message: "That file is over 950 KB. Download a shorter date range and upload each part." };
    }
    try {
      const summary = await dependencies.importExport({ text: await file.text(), companyId: access.companyId });
      dependencies.revalidate();
      return {
        status: "succeeded",
        written: summary.written,
        totalRows: summary.totalRows,
        skippedMissingPhone: summary.skipped.missingPhone,
        skippedMissingDate: summary.skipped.missingDate,
      };
    } catch (error) {
      if (error instanceof LeadMasterExportError) return { status: "failed", message: EXPORT_ERRORS[error.reason] };
      return { status: "failed", message: "The upload couldn't be saved. Try again." };
    }
  };
}
