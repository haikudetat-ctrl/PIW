"use client";

import { useActionState } from "react";
import { Card } from "@/components/ui/card";
import { primaryButtonClasses } from "@/components/ui/form";
import { LeadMasterSync } from "./leadmaster-sync";
import { uploadLeadMasterExport } from "./leadmaster-upload-actions";
import { idleLeadMasterUploadState, type LeadMasterUploadState } from "./leadmaster-upload-state";

function plural(count: number, noun: string) {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;
}

export type LeadMasterLastSync = { finishedAt: string; written: number } | null;

function syncedAt(value: string) {
  return new Date(value).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/New_York",
  });
}

export function LeadMasterUploadPanel({ lastSync = null }: { lastSync?: LeadMasterLastSync }) {
  const [state, action, pending] = useActionState<LeadMasterUploadState, FormData>(
    uploadLeadMasterExport,
    idleLeadMasterUploadState,
  );
  const skipped = (state.skippedMissingPhone ?? 0) + (state.skippedMissingDate ?? 0);
  return (
    <Card title="Upload LeadMaster search results" ariaLabel="Upload LeadMaster search results">
      <div className="flex flex-col gap-4">
        <p className="text-sm text-ink" data-testid="leadmaster-last-sync">
          {lastSync
            ? `Last synced ${syncedAt(lastSync.finishedAt)} ET, ${lastSync.written.toLocaleString()} records.`
            : "Not synced yet."}
        </p>
        <p className="text-sm text-ink-muted">
          In LeadMaster, run a search, download the results as .csv, and upload the file here. Rake matches each row
          to its leads by phone and shows the rep and stage on Today and Lead review. Uploading the same rows again
          updates them. Add the Record ID column to the search layout if you can, so rows are keyed the way
          LeadMaster keys them.
        </p>
        <form action={action} className="flex flex-wrap items-center gap-3">
          <input
            type="file"
            name="file"
            accept=".csv,text/csv"
            required
            aria-label="LeadMaster .csv file"
            className="text-sm text-ink"
          />
          <button type="submit" className={primaryButtonClasses} disabled={pending}>
            {pending ? "Uploading…" : "Upload"}
          </button>
        </form>
        {state.status === "succeeded" ? (
          <p role="status" className="text-sm text-ink">
            Saved {plural(state.written ?? 0, "record")} from {plural(state.totalRows ?? 0, "row")}.
            {skipped > 0
              ? ` Skipped ${plural(skipped, "row")} without a phone number or Entered date.`
              : ""}
          </p>
        ) : null}
        {state.status === "failed" ? (
          <p role="alert" className="text-sm text-danger">{state.message}</p>
        ) : null}
        <LeadMasterSync />
      </div>
    </Card>
  );
}
