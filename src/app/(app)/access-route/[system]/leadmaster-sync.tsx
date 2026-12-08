"use client";

import { useEffect, useRef, useState } from "react";
import { primaryButtonClasses } from "@/components/ui/form";
import {
  LEADMASTER_SYNC_MESSAGE,
  LEADMASTER_SYNC_PRESETS,
  RAKE_READY_MESSAGE,
  isLeadMasterOrigin,
  leadMasterBookmarkletHref,
  splitCsv,
} from "@/modules/access-route/leadmaster-bookmarklet";
import { uploadLeadMasterExport } from "./leadmaster-upload-actions";
import { idleLeadMasterUploadState, type LeadMasterUploadState } from "./leadmaster-upload-state";

type SyncState =
  | { status: "idle" }
  | { status: "waiting" }
  | { status: "importing"; part: number; parts: number }
  | { status: "done"; written: number; totalRows: number; skipped: number }
  | { status: "failed"; message: string };

type Upload = (previous: LeadMasterUploadState, formData: FormData) => Promise<LeadMasterUploadState>;

/** Imports the rows a LeadMaster tab sent, in parts small enough for one request each. */
export async function importSyncedCsv(
  csv: string,
  upload: Upload,
  onPart: (part: number, parts: number) => void,
): Promise<SyncState> {
  const parts = splitCsv(csv);
  if (!parts.length) return { status: "failed", message: "LeadMaster sent no rows." };
  let written = 0;
  let totalRows = 0;
  let skipped = 0;
  for (let index = 0; index < parts.length; index += 1) {
    onPart(index + 1, parts.length);
    const form = new FormData();
    form.set("file", new File([parts[index]], `leadmaster-sync-${index + 1}.csv`, { type: "text/csv" }));
    const result = await upload(idleLeadMasterUploadState, form);
    if (result.status !== "succeeded") {
      return {
        status: "failed",
        message: `${result.message ?? "The sync couldn't be saved."}${index > 0 ? ` ${written.toLocaleString()} records were saved before that.` : ""}`,
      };
    }
    written += result.written ?? 0;
    totalRows += result.totalRows ?? 0;
    skipped += (result.skippedMissingPhone ?? 0) + (result.skippedMissingDate ?? 0);
  }
  return { status: "done", written, totalRows, skipped };
}

function plural(count: number, noun: string) {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * The "Sync to Rake" bookmarklet link, and the receiver for rows it sends when
 * this page was opened by it from a LeadMaster tab.
 */
export function LeadMasterSync({ upload = uploadLeadMasterExport }: { upload?: Upload }) {
  const links = useRef<Record<string, HTMLAnchorElement | null>>({});
  const [state, setState] = useState<SyncState>({ status: "idle" });

  useEffect(() => {
    // React won't render a javascript: href, so each bookmarklet is set on its DOM node.
    const receiver = new URL("/access-route/leadmaster", window.location.origin).toString();
    for (const preset of LEADMASTER_SYNC_PRESETS) {
      links.current[preset.id]?.setAttribute("href", leadMasterBookmarkletHref(receiver, preset));
    }
    links.current.current?.setAttribute("href", leadMasterBookmarkletHref(receiver));
  }, []);

  useEffect(() => {
    const opener = window.opener as Window | null;
    if (!opener) return;
    let received = false;
    // Only "I'm ready" goes out, never data, so any target origin is safe.
    const ping = window.setInterval(() => {
      opener.postMessage({ type: RAKE_READY_MESSAGE }, "*");
      if (!received) setState((current) => (current.status === "idle" ? { status: "waiting" } : current));
    }, 500);
    const stopWaiting = window.setTimeout(() => {
      window.clearInterval(ping);
      if (!received) setState({ status: "idle" });
    }, 10 * 60_000);
    const onMessage = (event: MessageEvent) => {
      if (received || event.source !== opener || !isLeadMasterOrigin(event.origin)) return;
      const data = event.data as { type?: unknown; csv?: unknown } | null;
      if (!data || data.type !== LEADMASTER_SYNC_MESSAGE || typeof data.csv !== "string") return;
      received = true;
      window.clearInterval(ping);
      void importSyncedCsv(data.csv, upload, (part, parts) => setState({ status: "importing", part, parts }))
        .then(setState)
        .catch(() => setState({ status: "failed", message: "The sync couldn't be saved. Try again." }));
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.clearInterval(ping);
      window.clearTimeout(stopWaiting);
      window.removeEventListener("message", onMessage);
    };
  }, [upload]);

  return (
    <div className="flex flex-col gap-2 border-t border-border pt-4">
      <p className="text-sm font-medium text-ink">Sync from LeadMaster in one click</p>
      <p className="text-sm text-ink-muted">
        Drag these buttons to your browser&apos;s bookmarks bar. Then click one from any LeadMaster page while you&apos;re
        signed in. It runs its own search in your LeadMaster login, reads every page of results and opens this page to
        save them. It doesn&apos;t edit any LeadMaster record; it may switch your results view for a moment to read
        Status and rep notes, then switches it back.
      </p>
      <ul className="flex flex-col gap-2">
        {LEADMASTER_SYNC_PRESETS.map((preset) => (
          <li key={preset.id} className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
            <a
              ref={(node) => {
                links.current[preset.id] = node;
              }}
              href="#"
              onClick={(event) => event.preventDefault()}
              className={primaryButtonClasses}
              data-testid={`leadmaster-bookmarklet-${preset.id}`}
            >
              {preset.label}
            </a>
            <span>{preset.description}</span>
          </li>
        ))}
        <li className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
          <a
            ref={(node) => {
              links.current.current = node;
            }}
            href="#"
            onClick={(event) => event.preventDefault()}
            className={primaryButtonClasses}
            data-testid="leadmaster-bookmarklet"
          >
            Sync current search
          </a>
          <span>Reads the LeadMaster search results page you have open, for any other search.</span>
        </li>
      </ul>
      {state.status === "waiting" ? (
        <p role="status" className="text-sm text-ink">Waiting for LeadMaster to send its results…</p>
      ) : null}
      {state.status === "importing" ? (
        <p role="status" className="text-sm text-ink">
          Saving LeadMaster records{state.parts > 1 ? `, part ${state.part} of ${state.parts}` : ""}…
        </p>
      ) : null}
      {state.status === "done" ? (
        <p role="status" className="text-sm text-ink">
          Synced {plural(state.written, "record")} from {plural(state.totalRows, "row")}.
          {state.skipped > 0 ? ` Skipped ${plural(state.skipped, "row")} without a phone number or Entered date.` : ""}
        </p>
      ) : null}
      {state.status === "failed" ? (
        <p role="alert" className="text-sm text-danger">{state.message}</p>
      ) : null}
    </div>
  );
}
