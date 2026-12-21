import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { draftCloseoutContent } = await import("./content-runtime");

type Row = Parameters<typeof draftCloseoutContent>[1];

function closeout(overrides: Partial<Row> = {}): Row {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    company_id: "22222222-2222-4222-8222-222222222222",
    job_jnid: "job-1",
    status: "submitted",
    photo_release: "granted",
    prefill: {
      job: { city: "Linwood", state: "NJ", shingle_line: "Landmark", address_line1: "14 Maple Avenue", customer_name: "Dana Whitfield" },
      roofr: { squares: 24.5, pitch_12: 6 },
    },
    squares_installed: 24.5,
    install_started_on: "2026-12-01",
    install_completed_on: "2026-12-02",
    layers_removed: 1,
    decking_sheets_replaced: 0,
    feature_note: null,
    replacement_reason: "A leak over the kitchen after a storm.",
    crew_findings: null,
    homeowner_name: "Dana Whitfield",
    selected_photo_jnids: ["a", "b"],
    ...overrides,
  } as Row;
}

function fakeDatabase(options: { town?: boolean } = {}) {
  const upserts: { rows: Record<string, unknown>[]; options: unknown }[] = [];
  const updates: Record<string, unknown>[] = [];
  const database = {
    from(table: string) {
      if (table === "companies") {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { name: "Shoreline Roofing" }, error: null }) }) }) };
      }
      if (table === "job_closeout_settings") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  content_voice: null,
                  content_call_to_action: "Get My Free Roof Estimate",
                  content_link: null,
                  content_company_facts: null,
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "job_closeout_content_drafts") {
        return {
          upsert: async (rows: Record<string, unknown>[], upsertOptions: unknown) => {
            upserts.push({ rows, options: upsertOptions });
            return { error: null };
          },
        };
      }
      if (table === "job_closeouts") {
        return {
          update: (values: Record<string, unknown>) => {
            updates.push(values);
            return { eq: async () => ({ error: null }) };
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
  void options;
  return { database: database as never, upserts, updates };
}

describe("draftCloseoutContent", () => {
  it("writes three drafts without the homeowner or the street, and never overwrites existing ones", async () => {
    const { database, upserts, updates } = fakeDatabase();
    const outcome = await draftCloseoutContent(database, closeout(), {});
    expect(outcome).toBe("drafted");
    expect(upserts).toHaveLength(1);
    expect(upserts[0]?.options).toEqual({ onConflict: "closeout_id,channel", ignoreDuplicates: true });
    expect(upserts[0]?.rows.map((row) => row.channel)).toEqual(["project_post", "facebook", "google_business"]);
    const text = JSON.stringify(upserts[0]?.rows);
    expect(text).toContain("Linwood");
    expect(text).not.toContain("Whitfield");
    expect(text).not.toContain("Maple");
    expect(updates[0]?.content_drafted_at).toEqual(expect.any(String));
    expect(updates[0]?.content_error).toBeNull();
    expect(upserts[0]?.rows[0]?.slug).toBe("roof-replacement-linwood-nj-december-2026");
  });

  it("writes only the short posts, with a note, when the closeout has no story", async () => {
    const { database, upserts, updates } = fakeDatabase();
    await draftCloseoutContent(database, closeout({ replacement_reason: null }), {});
    expect(upserts[0]?.rows.map((row) => row.channel)).toEqual(["facebook", "google_business"]);
    expect(updates[0]?.content_error).toContain("No website post was drafted");
  });

  it("refuses a closeout whose homeowner declined photos", async () => {
    const { database, upserts } = fakeDatabase();
    await expect(draftCloseoutContent(database, closeout({ photo_release: "declined" }), {})).rejects.toThrow(
      "not cleared for marketing drafts",
    );
    expect(upserts).toHaveLength(0);
  });

  it("drafts a closeout whose homeowner was never asked about photos", async () => {
    const { database, upserts } = fakeDatabase();
    await draftCloseoutContent(database, closeout({ photo_release: "not_asked" }), {});
    expect(upserts[0]?.rows.map((row) => row.channel)).toContain("facebook");
  });

  it("drafts nothing when the job has no town", async () => {
    const { database, upserts, updates } = fakeDatabase();
    const outcome = await draftCloseoutContent(database, closeout({ prefill: { job: { city: null } } }), {});
    expect(outcome).toBe("skipped_no_town");
    expect(upserts).toHaveLength(0);
    expect(updates[0]?.content_error).toContain("No town");
  });
});
