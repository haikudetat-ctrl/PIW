import { NextRequest } from "next/server";
import { describe, expect, test, vi } from "vitest";
import { handleAllSeasonLeadExportRequest, toExportRow, type AllSeasonLeadExportRow } from "./route";

const TOKEN = "t".repeat(40);

function request(query = "", token: string | null = TOKEN) {
  return new NextRequest(`https://piw.example/api/integrations/all-season/lead-export${query}`, {
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
  });
}

const exportRow: AllSeasonLeadExportRow = {
  id: "11111111-1111-4111-8111-111111111111",
  received_at: "2026-12-05T13:23:25Z",
  source_system: "all-season-website",
  name: "Pat Example",
  phone: "+16095550100",
  email: "pat@example.com",
  address: "1 Main St, Trenton, NJ 08618",
  service_requested: "solar",
  stage: "new",
  original_lead_source: "website-quote",
  campaign: "all-season-quote",
  utm_source: null,
  utm_campaign: null,
  meta_lead_id: null,
  ownership: null,
  meta_form_id: null,
  updated_at: "2026-12-05T13:23:25Z",
};

describe("All Season lead export", () => {
  test("rejects a missing or wrong bearer token without reading leads", async () => {
    const listLeads = vi.fn();
    for (const token of [null, "wrong-token"]) {
      const response = await handleAllSeasonLeadExportRequest(request("", token), { expectedToken: TOKEN, listLeads });
      expect(response.status).toBe(401);
    }
    expect(listLeads).not.toHaveBeenCalled();
  });

  test("returns leads and passes the since cursor through", async () => {
    const listLeads = vi.fn(async () => [exportRow]);
    const response = await handleAllSeasonLeadExportRequest(
      request("?since=2026-12-01T00:00:00Z"),
      { expectedToken: TOKEN, listLeads },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ leads: [exportRow], truncated: false });
    expect(listLeads).toHaveBeenCalledWith({ since: "2026-12-01T00:00:00Z", limit: 2000 });
  });

  test("rejects a since value that is not a datetime", async () => {
    const listLeads = vi.fn();
    const response = await handleAllSeasonLeadExportRequest(request("?since=yesterday"), { expectedToken: TOKEN, listLeads });
    expect(response.status).toBe(400);
    expect(listLeads).not.toHaveBeenCalled();
  });

  test("answers 503 when the database read fails", async () => {
    const response = await handleAllSeasonLeadExportRequest(request(), {
      expectedToken: TOKEN,
      listLeads: async () => { throw new Error("db down"); },
      reportError: () => undefined,
    });
    expect(response.status).toBe(503);
  });

  test("maps an imported Meta instant form lead with its own/rent answer", () => {
    const row = toExportRow({
      id: "22222222-2222-4222-8222-222222222222",
      created_at: "2026-12-05T10:00:00Z",
      updated_at: "2026-12-05T10:00:00Z",
      source_submitted_at: "2026-12-05T09:59:00Z",
      source_system: "meta-instant-form",
      name: "Sam Example",
      phone: "609-555-0101",
      phone_e164: "+16095550101",
      email: "sam@example.com",
      submitted_address: "2 Main St, Trenton, NJ 08618",
      service_requested: null,
      stage: "new",
      original_lead_source: null,
      campaign: "AC Expressway",
      utm_source: null,
      utm_campaign: null,
      meta_lead_id: null,
      meta_instant_form_leads: [{ ownership: "owner", form_id: "1780195656546566", meta_lead_id: "1623120536236201" }],
    });
    expect(row).toMatchObject({
      received_at: "2026-12-05T09:59:00Z",
      phone: "+16095550101",
      meta_lead_id: "1623120536236201",
      ownership: "owner",
      meta_form_id: "1780195656546566",
    });
  });
});
