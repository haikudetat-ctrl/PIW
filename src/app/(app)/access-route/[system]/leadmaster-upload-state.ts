export type LeadMasterUploadState = {
  status: "idle" | "succeeded" | "failed";
  message?: string;
  written?: number;
  totalRows?: number;
  skippedMissingPhone?: number;
  skippedMissingDate?: number;
};

export const idleLeadMasterUploadState: LeadMasterUploadState = { status: "idle" };
