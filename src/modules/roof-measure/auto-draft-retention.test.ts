import {describe, expect, test, vi} from "vitest";
import type {SupabaseClient} from "@supabase/supabase-js";
import type {Database} from "@/lib/database.types";
import {purgeRoofAutoDrafts} from "./auto-draft-retention";

const client = (result: {data: number | null; error: {code: string; message: string} | null}) =>
  ({rpc: vi.fn(async () => result)}) as unknown as SupabaseClient<Database>;

describe("purgeRoofAutoDrafts", () => {
  test("returns the purged count", async () => {
    await expect(purgeRoofAutoDrafts(client({data: 3, error: null}), "c")).resolves.toEqual({purged: 3});
  });

  test("reports a missing migration instead of failing the retention job", async () => {
    await expect(purgeRoofAutoDrafts(client({data: null, error: {code: "PGRST202", message: "not found"}}), "c"))
      .resolves.toEqual({purged: 0, skipped: "roof auto drafts not installed"});
  });

  test("throws other errors so the step retries", async () => {
    await expect(purgeRoofAutoDrafts(client({data: null, error: {code: "XX000", message: "boom"}}), "c")).rejects.toThrow();
  });
});
