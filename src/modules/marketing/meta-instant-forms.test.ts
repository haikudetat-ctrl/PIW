import { describe, expect, test, vi } from "vitest";
import { createHash } from "node:crypto";
import { MetaLeadsClient, parseInstantFormLead, readOwnership } from "./meta-instant-forms";
import { buildMetaCrmPayload, MetaCrmEventsClient, type MetaCrmEvent } from "./meta-crm-events";
import { MetaSeedAudienceClient, toSeedRow } from "./meta-seed-audience";
import {
  importInstantFormLeads,
  parseFormIds,
  replaceSeedAudience,
  sendQueuedOutcomes,
} from "./meta-instant-form-sync";
import type { MetaInstantFormRepository } from "./meta-instant-form-repository";

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

const rawLead = {
  id: "19051040206636517",
  created_time: "2026-11-29T00:08:56+0000",
  form_id: "123456789",
  campaign_name: "AC Expressway",
  field_data: [
    { name: "full_name", values: ["Thomas Example"] },
    { name: "phone_number", values: ["+16095550123"] },
    { name: "email", values: [" Thomas@Example.com "] },
    { name: "street_address", values: ["4 La Dunette Dr"] },
    { name: "city", values: ["Toms River"] },
    { name: "state", values: ["nj"] },
    { name: "zip_code", values: ["08757"] },
    { name: "do_you_own_or_rent_your_home?", values: ["Own"] },
  ],
};

describe("readOwnership", () => {
  const field = (name: string, value: string) => [{ name, values: [value] }];

  test.each([
    ["do_you_own_or_rent_your_home?", "Own", "owner"],
    ["do_you_own_or_rent_your_home?", "Rent", "renter"],
    ["do_you_own_or_rent_your_home?", "I'm renting", "renter"],
    ["own_or_rent", "Homeowner", "owner"],
    ["do_you_own_your_home?", "Yes", "owner"],
    ["do_you_own_your_home?", "No", "renter"],
    ["do_you_own_or_rent_your_home?", "Yes", "unknown"],
    ["roof_age", "Own", "unknown"],
  ])("%s = %s reads as %s", (name, value, expected) => {
    expect(readOwnership(field(name, value))).toBe(expected);
  });

  test("no ownership question is unknown", () => {
    expect(readOwnership([])).toBe("unknown");
  });
});

describe("parseInstantFormLead", () => {
  test("keeps every answer and normalizes contact fields", () => {
    const lead = parseInstantFormLead(rawLead, "999");
    expect(lead).toMatchObject({
      metaLeadId: "19051040206636517",
      formId: "123456789",
      metaCreatedAt: "2026-11-29T00:08:56.000Z",
      campaignName: "AC Expressway",
      ownership: "owner",
      name: "Thomas Example",
      phoneE164: "+16095550123",
      emailNormalized: "thomas@example.com",
      submittedAddress: "4 La Dunette Dr, Toms River, nj 08757",
      zip: "08757",
      stateCode: "NJ",
    });
    expect(lead.fieldData).toHaveLength(8);
  });

  test("a lead without contact fields still parses, with nulls", () => {
    const lead = parseInstantFormLead({ id: "1234567", created_time: "2026-11-29T00:08:56+0000" }, "999");
    expect(lead).toMatchObject({ formId: "999", name: null, email: null, phoneE164: null, ownership: "unknown" });
  });

  test("rejects a lead without a numeric Meta ID", () => {
    expect(() => parseInstantFormLead({ ...rawLead, id: "abc" }, "999")).toThrow();
  });
});

describe("MetaLeadsClient", () => {
  test("filters by time and follows Graph paging only", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: [rawLead],
        paging: { next: "https://graph.facebook.com/v21.0/123456789/leads?after=abc" },
      })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [rawLead] })));
    const client = new MetaLeadsClient({ accessToken: "token", graphApiVersion: "v21.0", fetchImpl });

    const leads = await client.listFormLeads("123456789", new Date("2026-11-01T00:00:00Z"));

    expect(leads).toHaveLength(2);
    const first = new URL(fetchImpl.mock.calls[0][0]);
    expect(first.pathname).toBe("/v21.0/123456789/leads");
    expect(JSON.parse(first.searchParams.get("filtering")!)).toEqual([
      { field: "time_created", operator: "GREATER_THAN", value: 1793491200 },
    ]);
    expect(fetchImpl.mock.calls[0][1].headers.authorization).toBe("Bearer token");
  });

  test("refuses a paging link off the Graph API", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      data: [], paging: { next: "https://example.com/leads" },
    })));
    const client = new MetaLeadsClient({ accessToken: "token", graphApiVersion: "v21.0", fetchImpl });
    await expect(client.listFormLeads("123456789", new Date())).rejects.toThrow("invalid_paging");
  });
});

const event: MetaCrmEvent = {
  deliveryId: "90000000-0000-4000-8000-000000000001",
  metaLeadId: "19051040206636517",
  stage: "Sold",
  eventTime: "2026-11-29T12:00:00.000Z",
  value: 18000,
  emailNormalized: "thomas@example.com",
  phoneE164: "+16095550123",
};

describe("buildMetaCrmPayload", () => {
  test("sends the lead ID as an exact number with hashed contact keys", () => {
    const body = buildMetaCrmPayload([event]);
    expect(body).toContain('"lead_id":19051040206636517');
    expect(JSON.parse(body).data[0]).toMatchObject({
      event_name: "Sold",
      event_time: 1795953600,
      action_source: "system_generated",
      user_data: { em: [sha("thomas@example.com")], ph: [sha("16095550123")] },
      custom_data: { event_source: "crm", lead_event_source: "PIW", value: 18000, currency: "USD" },
    });
  });

  test("leaves value out of stages without one", () => {
    const body = JSON.parse(buildMetaCrmPayload([{ ...event, stage: "Homeowner", value: null }]));
    expect(body.data[0].custom_data).toEqual({ event_source: "crm", lead_event_source: "PIW" });
  });
});

describe("MetaCrmEventsClient", () => {
  test("sent only when Meta received every event", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ events_received: 1, fbtrace_id: "t" })));
    const client = new MetaCrmEventsClient({ datasetId: "3142520615938086", accessToken: "x", graphApiVersion: "v21.0", fetchImpl });
    await expect(client.send([event])).resolves.toEqual({ outcome: "sent", httpStatus: 200, diagnostic: "t" });
    expect(fetchImpl.mock.calls[0][0]).toBe("https://graph.facebook.com/v21.0/3142520615938086/events");
  });

  test("rate limits retry, bad requests do not", async () => {
    const limited = vi.fn().mockResolvedValue(new Response("{}", { status: 429 }));
    const rejected = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 100 } }), { status: 400 }));
    const make = (fetchImpl: typeof fetch) =>
      new MetaCrmEventsClient({ datasetId: "1", accessToken: "x", graphApiVersion: "v21.0", fetchImpl });
    expect((await make(limited).send([event])).outcome).toBe("retryable_failed");
    expect(await make(rejected).send([event])).toMatchObject({ outcome: "permanent_failed", diagnostic: "meta_error:100" });
  });
});

describe("seed audience", () => {
  test("hashes each key and keeps the value plain", () => {
    const row = toSeedRow({
      emailNormalized: "Ann@Example.com",
      phoneNormalized: "+16095551234",
      firstName: "Ann-Marie",
      lastName: "O'Neil",
      zip: "08757-1234",
      state: "New Jersey",
      lookalikeValue: 18000,
    });
    expect(row).toEqual([
      sha("ann@example.com"), sha("16095551234"), sha("annmarie"), sha("oneil"),
      sha("08757"), sha("nj"), sha("us"), 18000,
    ]);
  });

  test("a contact with no email or phone is left out", () => {
    expect(toSeedRow({
      emailNormalized: null, phoneNormalized: null, firstName: "A", lastName: "B",
      zip: null, state: null, lookalikeValue: 1,
    })).toBeNull();
  });

  test("replaces the audience in one session", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response("{}"));
    const client = new MetaSeedAudienceClient({
      audienceId: "238", accessToken: "x", graphApiVersion: "v21.0", fetchImpl, sessionId: () => 42,
    });
    await expect(client.replace([["a", "", "", "", "", "", "", 1]])).resolves.toEqual({
      outcome: "replaced", rowsSent: 1, diagnostic: "ok",
    });
    expect(fetchImpl.mock.calls[0][0]).toBe("https://graph.facebook.com/v21.0/238/usersreplace");
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).session).toEqual({
      session_id: 42, batch_seq: 1, last_batch_flag: true, estimated_num_total: 1,
    });
  });
});

function fakeRepository(overrides: Partial<MetaInstantFormRepository> = {}): MetaInstantFormRepository {
  return {
    latestImportedAt: vi.fn().mockResolvedValue(null),
    importLead: vi.fn().mockResolvedValue({ isNew: true }),
    queueOutcomes: vi.fn().mockResolvedValue(0),
    claimOutcomes: vi.fn().mockResolvedValue([]),
    completeOutcomes: vi.fn().mockResolvedValue(undefined),
    seedAudienceRows: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

describe("sync", () => {
  test("form IDs are deduplicated and must be numeric", () => {
    expect(parseFormIds(" 123, 456,123,abc,")).toEqual(["123", "456"]);
  });

  test("first import backfills 90 days, later ones overlap an hour", async () => {
    const now = new Date("2026-11-29T12:00:00Z");
    const source = { listFormLeads: vi.fn().mockResolvedValue([rawLead, { id: "bad" }]) };
    const repository = fakeRepository({
      latestImportedAt: vi.fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(new Date("2026-11-29T10:00:00Z")),
    });

    const summary = await importInstantFormLeads({ companyId: "c", formIds: ["1", "2"], source, repository, now });

    expect(source.listFormLeads.mock.calls[0][1]).toEqual(new Date("2026-08-31T12:00:00Z"));
    expect(source.listFormLeads.mock.calls[1][1]).toEqual(new Date("2026-11-29T09:00:00Z"));
    expect(summary).toEqual({ fetched: 4, imported: 2, skipped: 2, failedForms: [] });
  });

  test("one failing form does not stop the next", async () => {
    const source = {
      listFormLeads: vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce([rawLead]),
    };
    const summary = await importInstantFormLeads({ companyId: "c", formIds: ["1", "2"], source, repository: fakeRepository() });
    expect(summary.failedForms).toEqual(["1"]);
    expect(summary.imported).toBe(1);
  });

  test("outcomes are queued, sent in batches, and stop on a failure", async () => {
    const repository = fakeRepository({
      queueOutcomes: vi.fn().mockResolvedValue(2),
      claimOutcomes: vi.fn().mockResolvedValueOnce([event]).mockResolvedValueOnce([event]).mockResolvedValue([]),
    });
    const sender = {
      send: vi.fn()
        .mockResolvedValueOnce({ outcome: "sent", httpStatus: 200, diagnostic: "t" })
        .mockResolvedValueOnce({ outcome: "retryable_failed", httpStatus: 500, diagnostic: "http_500" }),
    };

    const summary = await sendQueuedOutcomes({ companyId: "c", repository, sender });

    expect(summary).toEqual({ queued: 2, sent: 1, failed: 1 });
    expect(repository.completeOutcomes).toHaveBeenCalledTimes(2);
    expect(repository.claimOutcomes).toHaveBeenCalledTimes(2);
  });

  test("seed audience drops contacts that cannot match", async () => {
    const repository = fakeRepository({
      seedAudienceRows: vi.fn().mockResolvedValue([
        { emailNormalized: "a@b.co", phoneNormalized: null, firstName: null, lastName: null, zip: null, state: null, lookalikeValue: 500 },
        { emailNormalized: null, phoneNormalized: null, firstName: "X", lastName: null, zip: null, state: null, lookalikeValue: 500 },
      ]),
    });
    const audience = { replace: vi.fn().mockResolvedValue({ outcome: "replaced", rowsSent: 1, diagnostic: "ok" }) };
    const result = await replaceSeedAudience({ companyId: "c", months: 36, quotedFloorValue: 500, repository, audience });
    expect(audience.replace.mock.calls[0][0]).toHaveLength(1);
    expect(result).toMatchObject({ candidates: 2, outcome: "replaced", rowsSent: 1 });
  });
});
