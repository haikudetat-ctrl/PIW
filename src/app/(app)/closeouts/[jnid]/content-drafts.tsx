"use client";

import { useState } from "react";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { inputClasses, labelClasses, plainButtonClasses, primaryButtonClasses, secondaryButtonClasses } from "@/components/ui/form";
import { CHANNEL_LABEL, CHANNEL_MAX_LENGTH, type ContentChannel } from "@/modules/closeouts/content";
import { rewriteContentDrafts, saveContentDraft } from "../actions";

export type ContentDraftView = {
  id: string;
  version: number;
  channel: ContentChannel;
  title: string | null;
  body: string;
  metaDescription: string | null;
  slug: string | null;
  imageAltText: string | null;
  status: "draft" | "approved" | "dismissed";
  source: "template" | "model";
};

const STATUS_LABEL: Record<ContentDraftView["status"], string> = {
  draft: "Needs review",
  approved: "Approved",
  dismissed: "Set aside",
};
const STATUS_TONE: Record<ContentDraftView["status"], BadgeTone> = {
  draft: "warning",
  approved: "success",
  dismissed: "neutral",
};

function DraftEditor({ draft, jobJnid }: { draft: ContentDraftView; jobJnid: string }) {
  const [title, setTitle] = useState(draft.title ?? "");
  const [body, setBody] = useState(draft.body);
  const [metaDescription, setMetaDescription] = useState(draft.metaDescription ?? "");
  const [copied, setCopied] = useState(false);
  const limit = CHANNEL_MAX_LENGTH[draft.channel];
  const tooLong = body.length > limit;

  async function copy() {
    try {
      await navigator.clipboard.writeText(draft.channel === "project_post" && title ? `${title}\n\n${body}` : body);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <form action={saveContentDraft} className="flex flex-col gap-3 border-b border-border px-5 py-4 last:border-b-0">
      <input type="hidden" name="draftId" value={draft.id} />
      <input type="hidden" name="version" value={draft.version} />
      <input type="hidden" name="jobJnid" value={jobJnid} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-ink">{CHANNEL_LABEL[draft.channel]}</h3>
        <span className="flex items-center gap-2">
          {draft.source === "template" ? <Badge tone="neutral">Built-in wording</Badge> : null}
          <Badge tone={STATUS_TONE[draft.status]}>{STATUS_LABEL[draft.status]}</Badge>
        </span>
      </div>
      {draft.channel === "project_post" ? (
        <label className={labelClasses}>
          Title
          <input name="title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} className={`${inputClasses} mt-1`} />
        </label>
      ) : (
        <input type="hidden" name="title" value="" />
      )}
      <label className={labelClasses}>
        Text
        <textarea
          name="body"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          rows={draft.channel === "project_post" ? 10 : 5}
          required
          className={`${inputClasses} mt-1 leading-relaxed`}
        />
      </label>
      <p className={`text-xs ${tooLong ? "text-danger" : "text-ink-subtle"}`}>
        {body.length.toLocaleString("en-US")} of {limit.toLocaleString("en-US")} characters
      </p>
      {draft.channel === "project_post" ? (
        <div className="flex flex-col gap-3 rounded-lg bg-surface-muted px-3 py-3">
          <p className="text-xs font-medium text-ink-muted">For search engines</p>
          <label className={labelClasses}>
            Description shown under the title in search results
            <textarea
              name="metaDescription"
              value={metaDescription}
              onChange={(event) => setMetaDescription(event.target.value)}
              rows={2}
              maxLength={200}
              className={`${inputClasses} mt-1`}
            />
            <span className={`mt-1 block text-xs ${metaDescription.length > 160 ? "text-danger" : "text-ink-subtle"}`}>
              {metaDescription.length} characters. Search results cut off around 160.
            </span>
          </label>
          <label className={labelClasses}>
            Page address
            <input name="slug" defaultValue={draft.slug ?? ""} maxLength={80} pattern="[a-z0-9]+(-[a-z0-9]+)*" className={`${inputClasses} mt-1`} />
          </label>
          <label className={labelClasses}>
            Photo alt text (adjust for each photo)
            <input name="imageAltText" defaultValue={draft.imageAltText ?? ""} maxLength={200} className={`${inputClasses} mt-1`} />
          </label>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {draft.status === "approved" ? (
          <button type="submit" name="intent" value="approved" disabled={tooLong} className={secondaryButtonClasses}>
            Save changes
          </button>
        ) : (
          <button type="submit" name="intent" value="approved" disabled={tooLong} className={primaryButtonClasses}>
            Approve
          </button>
        )}
        {draft.status === "draft" ? (
          <button type="submit" name="intent" value="draft" disabled={tooLong} className={secondaryButtonClasses}>
            Save draft
          </button>
        ) : (
          <button type="submit" name="intent" value="draft" disabled={tooLong} className={plainButtonClasses}>
            Back to review
          </button>
        )}
        {draft.status === "dismissed" ? null : (
          <button type="submit" name="intent" value="dismissed" className={plainButtonClasses}>
            Don&apos;t use
          </button>
        )}
        <button type="button" onClick={copy} className={plainButtonClasses}>
          {copied ? "Copied" : "Copy text"}
        </button>
      </div>
    </form>
  );
}

export function ContentDrafts({ drafts, jobJnid }: { drafts: ContentDraftView[]; jobJnid: string }) {
  return (
    <div className="flex flex-col">
      {drafts.map((draft) => (
        <DraftEditor key={`${draft.id}-${draft.version}`} draft={draft} jobJnid={jobJnid} />
      ))}
    </div>
  );
}

// The two answers that give a job its story. On a submitted closeout they
// can still be filled in here; saving replaces the drafts with new ones.
export function StoryForm({
  closeoutId,
  jobJnid,
  replacementReason,
  crewFindings,
  hasDrafts,
}: {
  closeoutId: string;
  jobJnid: string;
  replacementReason: string | null;
  crewFindings: string | null;
  hasDrafts: boolean;
}) {
  return (
    <form action={rewriteContentDrafts} className="flex flex-col gap-3 px-5 py-4">
      <input type="hidden" name="closeoutId" value={closeoutId} />
      <input type="hidden" name="jobJnid" value={jobJnid} />
      <h3 className="text-[13px] font-semibold text-ink">The story of this job</h3>
      <p className="text-xs text-ink-muted">
        Drafts are only as good as these two answers. Leave out the homeowner&apos;s name and the street.
      </p>
      <label className={labelClasses}>
        Why did the homeowner replace the roof?
        <input name="replacementReason" defaultValue={replacementReason ?? ""} maxLength={280} className={`${inputClasses} mt-1`} />
      </label>
      <label className={labelClasses}>
        What did the crew find once the old roof was off, and what did they do about it?
        <textarea name="crewFindings" defaultValue={crewFindings ?? ""} maxLength={500} rows={2} className={`${inputClasses} mt-1`} />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={secondaryButtonClasses}>
          Save and write new drafts
        </button>
        {hasDrafts ? <span className="text-xs text-ink-subtle">Replaces the drafts above, including any edits.</span> : null}
      </div>
    </form>
  );
}
