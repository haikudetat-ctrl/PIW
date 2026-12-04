import { createHash } from "node:crypto";
import { wallTimeToInstant } from "@/modules/booking/zoned-time";
import type { AccessRouteRepository, LeadMasterRecordRow } from "./contracts";
import { normalizeEmail, normalizePhone, redactedRecord } from "./normalize";

// Reads a LeadMaster search-results download (Search > Download, a .csv file)
// into leadmaster_records. This is the way in until LeadMaster grants API
// access; the scheduled API read fills the same table once it is on.

// Server actions accept 1 MB bodies by default; about 8,000 LeadMaster rows.
export const LEADMASTER_EXPORT_MAX_BYTES = 950 * 1024;
export const LEADMASTER_EXPORT_MAX_ROWS = 20_000;
const TIME_ZONE = "America/New_York";

/** RFC 4180 CSV: quoted fields, doubled quotes, commas and newlines in quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quoted) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && input[index + 1] === "\n") index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => cell.trim() !== ""));
}

type Column =
  | "recordId"
  | "entered"
  | "company"
  | "state"
  | "contact"
  | "phone"
  | "email"
  | "salesRep"
  | "stage"
  | "campaign"
  | "workgroup"
  | "disposition"
  | "lastUpdated"
  | "callAttempts"
  | "leadSource"
  | "repNotes";

// Header names seen on LeadMaster's search screen, plus close variants.
const HEADER_ALIASES: Record<Column, string[]> = {
  recordId: ["record id", "recordid", "recdno", "record #", "record no", "record number", "lead id"],
  entered: ["entered", "date entered", "entered date", "date created"],
  company: ["company", "company name"],
  state: ["state"],
  contact: ["contact", "contact name", "name"],
  phone: ["phone", "home phone", "phone number", "cell phone", "mobile phone"],
  email: ["email", "e-mail", "email address"],
  salesRep: ["sales rep", "salesrep", "rep", "account manager"],
  stage: ["stages", "stage"],
  campaign: ["campaign", "lead campaign"],
  workgroup: ["workgroup", "work group"],
  disposition: ["disposition", "status", "lead status"],
  lastUpdated: ["last updated", "last update", "date last updated", "last updated date"],
  callAttempts: ["number of call attempts", "call attempts", "# of call attempts", "attempts"],
  leadSource: ["lead source"],
  repNotes: ["sales rep comments/notes", "comments/notes", "rep notes", "notes"],
};

function headerKey(value: string): string {
  // LeadMaster labels some columns with a trailing period ("Sales Rep.").
  return value.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.:]+$/, "");
}

// LeadMaster's search screen shows "None" for an empty rep or campaign. That
// is stored as "" (known to be empty), while a missing column stays null
// (unknown), so a download without the column never erases what Rake knew.
function present(value: string | null): string | null {
  return value && value.toLowerCase() === "none" ? "" : value;
}

function count(value: string | null): number | null {
  const parsed = value === null ? Number.NaN : Number(value.replace(/[^\d]/g, ""));
  return value !== null && /\d/.test(value) && Number.isFinite(parsed) ? parsed : null;
}

export function mapHeaders(header: string[]): Partial<Record<Column, number>> {
  const keys = header.map(headerKey);
  const result: Partial<Record<Column, number>> = {};
  for (const [column, aliases] of Object.entries(HEADER_ALIASES) as [Column, string[]][]) {
    const index = keys.findIndex((key) => aliases.includes(key));
    if (index >= 0) result[column] = index;
  }
  return result;
}

/**
 * LeadMaster shows Eastern wall time ("12/4/2026", "12/4/2026 9:15 AM",
 * "12/04/2026 09:15:00"). ISO strings with an offset are accepted as is.
 */
export function parseLeadMasterDate(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/.test(trimmed)) {
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  const match = trimmed.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})(?:\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?)?$/,
  ) ?? trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::\d{2})?)?()$/);
  if (!match) return null;
  const iso = trimmed.includes("-");
  const year = Number(iso ? match[1] : match[3].length === 2 ? `20${match[3]}` : match[3]);
  const month = Number(iso ? match[2] : match[1]);
  const day = Number(iso ? match[3] : match[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  let hour = match[4] ? Number(match[4]) : 0;
  const minute = match[5] ? Number(match[5]) : 0;
  const meridiem = match[6]?.toLowerCase();
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === "pm" && hour !== 12) hour += 12;
    if (meridiem === "am" && hour === 12) hour = 0;
  }
  if (hour > 23 || minute > 59) return null;
  const dateKey = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  // A spring-forward gap time falls back to the hour after.
  const instant = wallTimeToInstant(dateKey, hour * 60 + minute, TIME_ZONE)
    ?? wallTimeToInstant(dateKey, hour * 60 + minute + 60, TIME_ZONE);
  return instant ? instant.toISOString() : null;
}

export type LeadMasterExportResult = {
  rows: LeadMasterRecordRow[];
  skipped: { missingPhone: number; missingDate: number };
  totalRows: number;
};

export class LeadMasterExportError extends Error {
  constructor(public readonly reason: "empty" | "missing_columns" | "too_many_rows") {
    super(`LeadMaster export rejected: ${reason}`);
    this.name = "LeadMasterExportError";
  }
}

function cell(cells: string[], index: number | undefined): string | null {
  if (index === undefined) return null;
  const value = cells[index]?.trim();
  return value ? value : null;
}

/**
 * Without a record number in the download, a row is keyed by its phone, its
 * Entered time and its contact, so uploading the same download twice updates
 * rather than duplicates. Add the Record ID column to the search layout to key
 * rows the way LeadMaster does.
 */
function syntheticRecordId(phone: string, enteredAt: string, contact: string | null): string {
  const digest = createHash("sha256").update(`${phone}|${enteredAt}|${(contact ?? "").toLowerCase()}`).digest("hex");
  return `csv:${digest.slice(0, 24)}`;
}

export function readLeadMasterExport(input: {
  text: string;
  companyId: string;
  ingestedAt: string;
}): LeadMasterExportResult {
  const table = parseCsv(input.text);
  if (table.length < 2) throw new LeadMasterExportError("empty");
  const [header, ...body] = table;
  if (body.length > LEADMASTER_EXPORT_MAX_ROWS) throw new LeadMasterExportError("too_many_rows");
  const columns = mapHeaders(header);
  if (columns.phone === undefined || columns.entered === undefined) throw new LeadMasterExportError("missing_columns");

  const skipped = { missingPhone: 0, missingDate: 0 };
  const byKey = new Map<string, LeadMasterRecordRow>();
  for (const cells of body) {
    const phone = normalizePhone(cell(cells, columns.phone));
    if (!phone) {
      skipped.missingPhone += 1;
      continue;
    }
    const enteredAt = parseLeadMasterDate(cell(cells, columns.entered) ?? "");
    if (!enteredAt) {
      skipped.missingDate += 1;
      continue;
    }
    const contact = cell(cells, columns.contact);
    const recordId = cell(cells, columns.recordId) ?? syntheticRecordId(phone, enteredAt, contact);
    const raw = Object.fromEntries(header.map((name, index) => [name.trim() || `column_${index + 1}`, cells[index] ?? ""]));
    const stage = cell(cells, columns.stage)?.toUpperCase() ?? null;
    byKey.set(recordId, {
      company_id: input.companyId,
      record_id: recordId,
      record_kind: "lead",
      recdno: cell(cells, columns.recordId),
      opportunity_id: null,
      external_lead_id: null,
      workgroup: cell(cells, columns.workgroup),
      lead_source: present(cell(cells, columns.leadSource)),
      disposition: present(cell(cells, columns.disposition)),
      opportunity_status: null,
      opportunity_stage: null,
      opportunity_value: null,
      entered_at: enteredAt,
      vendor_updated_at: parseLeadMasterDate(cell(cells, columns.lastUpdated) ?? ""),
      phone_normalized: phone,
      email_normalized: normalizeEmail(cell(cells, columns.email)),
      stage,
      sales_rep: present(cell(cells, columns.salesRep)),
      campaign: present(cell(cells, columns.campaign)),
      contact_name: contact,
      call_attempts: count(cell(cells, columns.callAttempts)),
      rep_notes: cell(cells, columns.repNotes),
      source: "csv_export",
      raw_payload: redactedRecord(raw),
      ingested_at: input.ingestedAt,
    });
  }
  return { rows: [...byKey.values()], skipped, totalRows: body.length };
}

const UPSERT_CHUNK = 500;

export type LeadMasterImportSummary = {
  totalRows: number;
  written: number;
  skipped: { missingPhone: number; missingDate: number };
};

/**
 * Upserts a parsed download and records it as a LeadMaster sync run, so the
 * Access Route health view shows when LeadMaster data last arrived.
 */
export async function importLeadMasterExport(input: {
  text: string;
  companyId: string;
  now: Date;
  repository: Pick<AccessRouteRepository, "beginRun" | "finishRun" | "upsertLeadMasterRecords">;
}): Promise<LeadMasterImportSummary> {
  const ingestedAt = input.now.toISOString();
  const parsed = readLeadMasterExport({ text: input.text, companyId: input.companyId, ingestedAt });
  const run = await input.repository.beginRun({
    companyId: input.companyId,
    sourceSystem: "leadmaster",
    syncKey: `leadmaster:csv_export:${ingestedAt}`,
  });
  let written = 0;
  try {
    for (let start = 0; start < parsed.rows.length; start += UPSERT_CHUNK) {
      written += await input.repository.upsertLeadMasterRecords(parsed.rows.slice(start, start + UPSERT_CHUNK));
    }
  } catch (error) {
    await input.repository.finishRun({
      runId: run.id,
      outcome: written > 0 ? "partial" : "failed",
      recordsSeen: parsed.totalRows,
      recordsWritten: written,
      errorCategory: "persistence_or_mapping",
      metadata: { source: "csv_export" },
    });
    throw error;
  }
  await input.repository.finishRun({
    runId: run.id,
    outcome: "succeeded",
    recordsSeen: parsed.totalRows,
    recordsWritten: written,
    metadata: { source: "csv_export", skipped: parsed.skipped },
  });
  return { totalRows: parsed.totalRows, written, skipped: parsed.skipped };
}
