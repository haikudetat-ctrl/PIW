import { Inngest } from "inngest";
import { describe, expect, it } from "vitest";
import {
  estimateWebhookConfigured,
  isPreviewDeployment,
  isScheduled,
  onlyWhen,
  scheduleGates,
  withoutSchedulesOnPreview,
} from "./schedule-gates";

const smsClient = {
  companyId: "7648b78d-836f-489e-ada1-9dcea8b22220",
  accountSid: `AC${"a".repeat(32)}`,
  apiKeySid: `SK${"b".repeat(32)}`,
  apiKeySecret: "secret",
  authToken: "token",
};

describe("scheduleGates", () => {
  it("leaves every gated schedule out of an unconfigured deployment", () => {
    for (const gate of Object.values(scheduleGates)) expect(gate({})).toBe(false);
  });

  it("schedules roof auto drafts only when their flag is exactly true", () => {
    expect(scheduleGates.roofAutoDrafts({ ROOF_AUTO_DRAFTS_ENABLED: "true" })).toBe(true);
    expect(scheduleGates.roofAutoDrafts({ ROOF_AUTO_DRAFTS_ENABLED: "yes" })).toBe(false);
  });

  it("schedules the setter callback SLA only when its flag is exactly true", () => {
    expect(scheduleGates.setterCallbackSla({ SETTER_CALLBACK_SLA_ENABLED: "true" })).toBe(true);
    expect(scheduleGates.setterCallbackSla({ SETTER_CALLBACK_SLA_ENABLED: "1" })).toBe(false);
    expect(scheduleGates.setterCallbackSla({ SETTER_CALLBACK_SLA_ENABLED: "false" })).toBe(false);
  });

  it("schedules approved booking texts only with a valid SMS client registry", () => {
    expect(scheduleGates.approvedBookingSms({
      TWILIO_SMS_CLIENTS_JSON: JSON.stringify([smsClient]),
    })).toBe(true);
    expect(scheduleGates.approvedBookingSms({ TWILIO_SMS_CLIENTS_JSON: "[]" })).toBe(false);
    expect(scheduleGates.approvedBookingSms({ TWILIO_SMS_CLIENTS_JSON: "not json" })).toBe(false);
  });

  it("schedules estimate delivery when either channel has a webhook", () => {
    expect(scheduleGates.estimateDeliverySender({
      ESTIMATE_EMAIL_WEBHOOK_URL: "https://hooks.example.com/email",
    })).toBe(true);
    expect(scheduleGates.estimateDeliverySender({
      ESTIMATE_SMS_WEBHOOK_URL: "https://hooks.example.com/sms",
    })).toBe(true);
    expect(scheduleGates.estimateDeliverySender({
      ESTIMATE_SMS_WEBHOOK_URL: "  ",
      ESTIMATE_EMAIL_WEBHOOK_URL: "",
    })).toBe(false);
  });

  it("schedules the access route reader when either vendor read is enabled", () => {
    expect(scheduleGates.accessRouteReadSync({ INTEGRATIONS_LEADMASTER_ENABLED: "true" })).toBe(true);
    expect(scheduleGates.accessRouteReadSync({ INTEGRATIONS_JOBNIMBUS_ENABLED: "true" })).toBe(true);
    expect(scheduleGates.accessRouteReadSync({
      INTEGRATIONS_LEADMASTER_ENABLED: "false",
      INTEGRATIONS_JOBNIMBUS_ENABLED: "false",
    })).toBe(false);
  });
});

describe("estimateWebhookConfigured", () => {
  it("checks each channel's own webhook", () => {
    const environment = { ESTIMATE_SMS_WEBHOOK_URL: "https://hooks.example.com/sms" };
    expect(estimateWebhookConfigured("sms", environment)).toBe(true);
    expect(estimateWebhookConfigured("email", environment)).toBe(false);
  });
});

describe("onlyWhen", () => {
  it("includes the function only when enabled", () => {
    expect(onlyWhen(true, "fn")).toEqual(["fn"]);
    expect(onlyWhen(false, "fn")).toEqual([]);
  });
});

describe("withoutSchedulesOnPreview", () => {
  const client = new Inngest({ id: "schedule-gates-test" });
  const everyMinute = client.createFunction(
    { id: "every-minute", triggers: { cron: "* * * * *" } },
    async () => null,
  );
  const onEvent = client.createFunction(
    { id: "on-event", triggers: { event: "test/happened" } },
    async () => null,
  );
  const cronAndEvent = client.createFunction(
    { id: "cron-and-event", triggers: [{ event: "test/happened" }, { cron: "0 * * * *" }] },
    async () => null,
  );
  const all = [everyMinute, onEvent, cronAndEvent];

  it("tells scheduled functions from event-triggered ones", () => {
    expect(isScheduled(everyMinute)).toBe(true);
    expect(isScheduled(onEvent)).toBe(false);
    expect(isScheduled(cronAndEvent)).toBe(true);
  });

  it("serves only event-triggered functions on a Vercel preview", () => {
    expect(withoutSchedulesOnPreview({ VERCEL_ENV: "preview" }, all)).toEqual([onEvent]);
  });

  it("keeps every function in production and local development", () => {
    expect(withoutSchedulesOnPreview({ VERCEL_ENV: "production" }, all)).toEqual(all);
    expect(withoutSchedulesOnPreview({ VERCEL_ENV: "development" }, all)).toEqual(all);
    expect(withoutSchedulesOnPreview({}, all)).toEqual(all);
  });

  it("lets Vercel's own environment win over DEPLOYMENT_ENV", () => {
    expect(isPreviewDeployment({ DEPLOYMENT_ENV: "preview" })).toBe(true);
    expect(isPreviewDeployment({ VERCEL_ENV: "production", DEPLOYMENT_ENV: "preview" })).toBe(false);
    expect(isPreviewDeployment({ VERCEL_ENV: "preview", DEPLOYMENT_ENV: "production" })).toBe(true);
  });
});
