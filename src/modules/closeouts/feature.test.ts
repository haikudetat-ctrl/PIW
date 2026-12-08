import { describe, expect, it } from "vitest";
import { jobCloseoutsEnabled } from "./feature";

describe("jobCloseoutsEnabled", () => {
  it("is off unless the flag is exactly true", () => {
    expect(jobCloseoutsEnabled({})).toBe(false);
    expect(jobCloseoutsEnabled({ JOB_CLOSEOUTS_ENABLED: "1" })).toBe(false);
    expect(jobCloseoutsEnabled({ JOB_CLOSEOUTS_ENABLED: "TRUE" })).toBe(false);
    expect(jobCloseoutsEnabled({ JOB_CLOSEOUTS_ENABLED: "true" })).toBe(true);
  });
});
