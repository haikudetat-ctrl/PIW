import { describe, expect, it, vi } from "vitest";
import {
  LeadMasterExportError,
  importLeadMasterExport,
  mapHeaders,
  parseCsv,
  parseLeadMasterDate,
  readLeadMasterExport,
} from "./leadmaster-export";

const COMPANY = "00000000-0000-4000-8000-000000000001";
const NOW = "2026-12-04T15:00:00.000Z";

// Same columns as LeadMaster's search results screen. Synthetic people only.
const EXPORT = [
  "Entered,Company,State,Contact,Phone,Sales Rep,Stages,Campaign",
  '12/04/2026 09:15 AM,"Synthetic Roofing, LLC",NJ,Alex Example,(609) 555-0101,Rep One,Opportunity,EBC1',
  "7/1/2026 2:05 PM,,NJ,Blair Example,609-555-0102,Rep Two,LEAD,SC",
  "12/3/2026,,PA,No Phone,,Rep One,LOST,RC",
  "not a date,,NJ,Bad Date,6095550104,Rep One,LEAD,RC",
].join("\r\n");

describe("parseCsv", () => {
  it("handles quotes, doubled quotes, embedded commas and newlines, and a BOM", () => {
    expect(parseCsv('﻿a,b\r\n"x, y","say ""hi""\nthere"\n\n')).toEqual([
      ["a", "b"],
      ["x, y", 'say "hi"\nthere'],
    ]);
  });
});

describe("parseLeadMasterDate", () => {
  it("reads LeadMaster's Eastern wall time in winter and summer", () => {
    expect(parseLeadMasterDate("12/04/2026 09:15 AM")).toBe("2026-12-04T14:15:00.000Z");
    expect(parseLeadMasterDate("7/1/2026 2:05 PM")).toBe("2026-07-01T18:05:00.000Z");
    expect(parseLeadMasterDate("12/3/2026")).toBe("2026-12-03T05:00:00.000Z");
    expect(parseLeadMasterDate("12/04/2026 00:30:00")).toBe("2026-12-04T05:30:00.000Z");
    expect(parseLeadMasterDate("12/4/2026 12:00 AM")).toBe("2026-12-04T05:00:00.000Z");
  });

  it("accepts ISO dates and rejects nonsense", () => {
    expect(parseLeadMasterDate("2026-12-04T09:15:00-05:00")).toBe("2026-12-04T14:15:00.000Z");
    expect(parseLeadMasterDate("2026-12-04")).toBe("2026-12-04T05:00:00.000Z");
    expect(parseLeadMasterDate("13/40/2026")).toBeNull();
    expect(parseLeadMasterDate("not a date")).toBeNull();
    expect(parseLeadMasterDate("")).toBeNull();
  });
});

describe("readLeadMasterExport", () => {
  it("maps the search-results columns to leadmaster_records rows", () => {
    const result = readLeadMasterExport({ text: EXPORT, companyId: COMPANY, ingestedAt: NOW });
    expect(result.totalRows).toBe(4);
    expect(result.skipped).toEqual({ missingPhone: 1, missingDate: 1 });
    expect(result.rows).toHaveLength(2);
    const [first, second] = result.rows;
    expect(first).toMatchObject({
      company_id: COMPANY,
      record_kind: "lead",
      phone_normalized: "+16095550101",
      entered_at: "2026-12-04T14:15:00.000Z",
      contact_name: "Alex Example",
      sales_rep: "Rep One",
      stage: "OPPORTUNITY",
      campaign: "EBC1",
      source: "csv_export",
      recdno: null,
      ingested_at: NOW,
    });
    expect(first.record_id).toMatch(/^csv:[0-9a-f]{24}$/);
    expect(first.raw_payload).toMatchObject({ Company: "Synthetic Roofing, LLC", State: "NJ" });
    expect(second).toMatchObject({ phone_normalized: "+16095550102", stage: "LEAD", sales_rep: "Rep Two" });
  });

  it("keys rows the same way on every upload, so a re-upload updates them", () => {
    const once = readLeadMasterExport({ text: EXPORT, companyId: COMPANY, ingestedAt: NOW });
    const again = readLeadMasterExport({ text: EXPORT, companyId: COMPANY, ingestedAt: "2026-12-05T15:00:00.000Z" });
    expect(again.rows.map((row) => row.record_id)).toEqual(once.rows.map((row) => row.record_id));
  });

  it("uses LeadMaster's record number when the download includes it", () => {
    const text = "Record ID,Entered,Phone,Stages\n4821,12/1/2026,6095550101,won\n4821,12/1/2026,6095550101,won";
    const result = readLeadMasterExport({ text, companyId: COMPANY, ingestedAt: NOW });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ record_id: "4821", recdno: "4821", stage: "WON" });
  });

  it("rejects a file without the columns it needs", () => {
    expect(() => readLeadMasterExport({ text: "Contact,Stages\nA,LEAD", companyId: COMPANY, ingestedAt: NOW }))
      .toThrow(LeadMasterExportError);
    expect(() => readLeadMasterExport({ text: "Entered,Phone", companyId: COMPANY, ingestedAt: NOW }))
      .toThrow(LeadMasterExportError);
  });

  it("reads LeadMaster's own column labels and treats None as empty", () => {
    const text = "Record ID,Entered,Phone,Sales Rep.,Stages,Campaign\n9,12/1/2026,6095550101,None,LEAD,None";
    const [row] = readLeadMasterExport({ text, companyId: COMPANY, ingestedAt: NOW }).rows;
    expect(row).toMatchObject({ sales_rep: "", campaign: "", stage: "LEAD" });
  });

  it("matches header names loosely", () => {
    expect(mapHeaders([" Date Entered ", "HOME PHONE", "Sales  Rep", "Stage"])).toEqual({
      entered: 0,
      phone: 1,
      salesRep: 2,
      stage: 3,
    });
  });
});

describe("importLeadMasterExport", () => {
  it("upserts the rows and records a LeadMaster sync run", async () => {
    const repository = {
      beginRun: vi.fn(async () => ({ id: "run-1", duplicate: false })),
      finishRun: vi.fn(async () => undefined),
      upsertLeadMasterRecords: vi.fn(async (rows: unknown[]) => rows.length),
    };
    const summary = await importLeadMasterExport({ text: EXPORT, companyId: COMPANY, now: new Date(NOW), repository });
    expect(summary).toEqual({ totalRows: 4, written: 2, skipped: { missingPhone: 1, missingDate: 1 } });
    expect(repository.beginRun).toHaveBeenCalledWith({
      companyId: COMPANY,
      sourceSystem: "leadmaster",
      syncKey: `leadmaster:csv_export:${NOW}`,
    });
    expect(repository.finishRun).toHaveBeenCalledWith(expect.objectContaining({
      runId: "run-1",
      outcome: "succeeded",
      recordsSeen: 4,
      recordsWritten: 2,
    }));
  });

  it("marks the run failed when nothing could be saved", async () => {
    const repository = {
      beginRun: vi.fn(async () => ({ id: "run-1", duplicate: false })),
      finishRun: vi.fn(async () => undefined),
      upsertLeadMasterRecords: vi.fn(async () => {
        throw new Error("Failed to persist LeadMaster records");
      }),
    };
    await expect(importLeadMasterExport({ text: EXPORT, companyId: COMPANY, now: new Date(NOW), repository }))
      .rejects.toThrow("Failed to persist");
    expect(repository.finishRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: "failed", recordsWritten: 0 }));
  });
});
