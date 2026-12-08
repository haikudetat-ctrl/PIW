import {describe, expect, test, vi} from "vitest";
import type {AutoDraftConfig} from "@/modules/roof-measure/auto-draft-config";
import type {AutoDraftDeps} from "@/modules/roof-measure/auto-draft";
import {runAutoDraftBatch, settlementFor, type AutoDraftRepository, type ClaimedDraft} from "./roof-auto-draft-sweeper";

const config: AutoDraftConfig = {
  companyId: "7648b78d-836f-489e-ada1-9dcea8b22220",
  apiKey: "key",
  startAt: "2026-12-03T05:00:00.000Z",
  dailyLimit: 80,
  batchSize: 10,
  states: ["NJ"],
};

function repository(claimed: ClaimedDraft[]): AutoDraftRepository & {settle: ReturnType<typeof vi.fn>} {
  return {
    enqueue: vi.fn(async () => claimed.length),
    claim: vi.fn(async () => claimed),
    settle: vi.fn(async () => undefined),
    reserveSolarCall: vi.fn(async () => true),
  };
}

const draft = (overrides: Partial<ClaimedDraft> = {}): ClaimedDraft => ({
  id: "d1",
  source_lead_id: "lead-1",
  address: "5 Elm St, Worcester, MA 01602",
  attempts: 1,
  ...overrides,
});

const deps: AutoDraftDeps = {
  states: ["NJ"],
  geocode: vi.fn(async () => {
    throw new Error("Google Places responded with 503");
  }),
  fetchSolar: vi.fn(),
};

describe("settlementFor", () => {
  test("retries a provider error, then gives up after three attempts", () => {
    expect(settlementFor(draft({attempts: 1}), {error: new Error("boom")})).toMatchObject({status: "queued", retryAfterMinutes: 15});
    expect(settlementFor(draft({attempts: 2}), {error: new Error("boom")})).toMatchObject({status: "queued", retryAfterMinutes: 30});
    expect(settlementFor(draft({attempts: 3}), {error: new Error("boom")})).toMatchObject({status: "failed", retryAfterMinutes: null});
  });
});

describe("runAutoDraftBatch", () => {
  test("queues, claims and settles every claimed draft", async () => {
    const repo = repository([
      draft({id: "out"}),
      draft({id: "redacted", address: null}),
      draft({id: "error", address: "1 Main St, Haddon Township, NJ 08108"}),
    ]);
    const result = await runAutoDraftBatch({config, repository: repo, deps});
    expect(result).toEqual({queued: 3, claimed: 3, counts: {out_of_area: 1, not_found: 1, queued: 1}});
    expect(repo.settle).toHaveBeenCalledTimes(3);
    expect(repo.settle).toHaveBeenCalledWith(expect.objectContaining({id: "error", status: "queued", errorCategory: "provider_error"}));
  });

  test("a draft that can't be saved is marked failed and the batch carries on", async () => {
    const repo = repository([draft({id: "bad"}), draft({id: "next", address: null})]);
    repo.settle.mockImplementationOnce(async () => {
      throw new Error("Roof auto-draft settle failed: 23514 check violation");
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await runAutoDraftBatch({config, repository: repo, deps});
    errors.mockRestore();
    expect(result.counts).toEqual({failed: 1, not_found: 1});
    expect(repo.settle).toHaveBeenCalledWith(expect.objectContaining({id: "bad", status: "failed", errorCategory: "save_failed"}));
    expect(repo.settle).toHaveBeenCalledWith(expect.objectContaining({id: "next", status: "not_found"}));
  });

  test("a draft claimed more than three times is failed without drawing it again", async () => {
    const geocode = vi.fn();
    const repo = repository([draft({id: "stuck", address: "1 Main St, Haddon Township, NJ 08108", attempts: 4})]);
    const result = await runAutoDraftBatch({config, repository: repo, deps: {...deps, geocode}});
    expect(result.counts).toEqual({failed: 1});
    expect(geocode).not.toHaveBeenCalled();
    expect(repo.settle).toHaveBeenCalledWith(expect.objectContaining({id: "stuck", status: "failed", errorCategory: "save_failed"}));
  });
});
