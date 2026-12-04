import { describe, expect, it } from "vitest";
import {
  activityFor,
  activityText,
  activityTone,
  latestActivityByPhone,
  stageLabel,
  type LeadMasterActivityRow,
} from "./leadmaster-activity";

function row(overrides: Partial<LeadMasterActivityRow>): LeadMasterActivityRow {
  return {
    phone_normalized: "+16095550101",
    stage: "LEAD",
    sales_rep: "Rep One",
    campaign: "EBC1",
    record_kind: "lead",
    entered_at: "2026-12-01T15:00:00.000Z",
    vendor_updated_at: null,
    ...overrides,
  };
}

describe("latestActivityByPhone", () => {
  it("keeps the most recently updated record for each phone", () => {
    const activity = latestActivityByPhone([
      row({ stage: "LEAD", entered_at: "2026-11-01T15:00:00.000Z" }),
      row({ stage: "OPPORTUNITY", sales_rep: "Rep Two", vendor_updated_at: "2026-12-03T15:00:00.000Z" }),
      row({ phone_normalized: "+16095550102", stage: "lost" }),
      row({ phone_normalized: null }),
    ]);
    expect(activity.size).toBe(2);
    expect(activity.get("+16095550101")).toMatchObject({ stage: "OPPORTUNITY", salesRep: "Rep Two" });
    expect(activity.get("+16095550102")?.stage).toBe("LOST");
  });

  it("prefers an opportunity over a lead record from the same moment", () => {
    const activity = latestActivityByPhone([
      row({ record_kind: "opportunity", stage: "OPPORTUNITY" }),
      row({ record_kind: "lead", stage: "LEAD" }),
    ]);
    expect(activity.get("+16095550101")?.stage).toBe("OPPORTUNITY");
  });
});

describe("activity display", () => {
  const activity = latestActivityByPhone([row({ stage: "OPPORTUNITY" })]);

  it("finds a phone in any format", () => {
    expect(activityFor(activity, "(609) 555-0101")?.salesRep).toBe("Rep One");
    expect(activityFor(activity, "609-555-0199")).toBeNull();
    expect(activityFor(activity, null)).toBeNull();
  });

  it("reads as rep and stage", () => {
    expect(activityText(activityFor(activity, "6095550101")!)).toBe("In LeadMaster · Rep One · Opportunity");
    expect(activityText({ phone: "+1", stage: null, salesRep: null, campaign: null, enteredAt: "2026-12-01T15:00:00.000Z" }))
      .toBe("In LeadMaster");
    expect(stageLabel("APPOINTMENT SET")).toBe("Appointment set");
  });

  it("treats won and lost as settled and anything else as being worked", () => {
    const base = { phone: "+1", salesRep: null, campaign: null, enteredAt: "2026-12-01T15:00:00.000Z" };
    expect(activityTone({ ...base, stage: "WON" })).toBe("won");
    expect(activityTone({ ...base, stage: "LOST" })).toBe("lost");
    expect(activityTone({ ...base, stage: "LEAD" })).toBe("active");
  });
});
