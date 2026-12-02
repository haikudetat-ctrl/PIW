import {describe, expect, test} from "vitest";
import {readAutoDraftConfig} from "./auto-draft-config";

const ready = {
  ROOF_AUTO_DRAFTS_ENABLED: "true",
  ROOF_AUTO_DRAFTS_START_AT: "2026-12-03T00:00:00-05:00",
  ROOF_MEASURE_GOOGLE_API_KEY: "key",
  ACCESS_ROUTE_COMPANY_ID: "7648b78d-836f-489e-ada1-9dcea8b22220",
};

describe("readAutoDraftConfig", () => {
  test("is off unless the flag is exactly true", () => {
    expect(readAutoDraftConfig({...ready, ROOF_AUTO_DRAFTS_ENABLED: "1"})).toEqual({ok: false, reason: "disabled"});
    expect(readAutoDraftConfig({})).toEqual({ok: false, reason: "disabled"});
  });

  test("needs a start time so switching on never backfills by accident", () => {
    expect(readAutoDraftConfig({...ready, ROOF_AUTO_DRAFTS_START_AT: ""}).ok).toBe(false);
    expect(readAutoDraftConfig({...ready, ROOF_AUTO_DRAFTS_START_AT: "soon"}).ok).toBe(false);
  });

  test("needs the Google key and the LeadConduit company", () => {
    expect(readAutoDraftConfig({...ready, ROOF_MEASURE_GOOGLE_API_KEY: undefined}).ok).toBe(false);
    expect(readAutoDraftConfig({...ready, ACCESS_ROUTE_COMPANY_ID: "nope"}).ok).toBe(false);
  });

  test("defaults to 80 a day in New Jersey", () => {
    const result = readAutoDraftConfig(ready);
    expect(result.ok && result.config).toMatchObject({dailyLimit: 80, states: ["NJ"], startAt: "2026-12-03T05:00:00.000Z"});
  });

  test("reads a daily limit and states, capped and cleaned", () => {
    const result = readAutoDraftConfig({...ready, ROOF_AUTO_DRAFTS_DAILY_LIMIT: "9000", ROOF_AUTO_DRAFTS_STATES: "nj, pa, x"});
    expect(result.ok && result.config).toMatchObject({dailyLimit: 500, states: ["NJ", "PA"]});
  });
});
