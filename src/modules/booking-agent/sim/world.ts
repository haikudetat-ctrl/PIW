import {ruleInterpreter} from "../rule-interpreter";
import type {
  AgentPorts,
  CancelOutcome,
  CompanyAgentConfig,
  HandoffReason,
  Interpreter,
  LeadFacts,
  ReserveOutcome,
  SessionState,
  TurnRecord,
} from "../types";

// An in-memory stand-in for PIW's calendar, suppression list, setter queue
// and message transport. It enforces the same contracts the real adapters
// must: capacity is finite, a reservation either exists or it does not, and
// an idempotency key never books twice. No network, no clock, no model.

/** Monday 10:00 in New York. */
export const SIM_NOW = "2026-12-07T15:00:00.000Z";

export const SLOT = {
  tue10: "2026-12-08T15:00:00.000Z",
  tue14: "2026-12-08T19:00:00.000Z",
  tue1730: "2026-12-08T22:30:00.000Z",
  wed9: "2026-12-09T14:00:00.000Z",
  wed13: "2026-12-09T18:00:00.000Z",
  thu11: "2026-12-10T16:00:00.000Z",
  thu18: "2026-12-10T23:00:00.000Z",
  fri10: "2026-12-11T15:00:00.000Z",
} as const;
export type SlotKey = keyof typeof SLOT;

export const SIM_COMPANY: CompanyAgentConfig = {
  companyId: "00000000-0000-4000-8000-00000000c001",
  // Fictional tenant. No real company's claims are embedded in the suite.
  companyName: "Northfield Roofing",
  mode: "auto",
  timezone: "America/New_York",
  quietStartHour: 21,
  quietEndHour: 8,
  serviceStates: ["NJ"],
  languages: ["en", "es"],
  minConfidence: 0.5,
  maxRepliesPerDay: 8,
  maxUnclear: 2,
  slotsToOffer: 3,
  knowledge: {
    price: "Pricing depends on your roof's size and materials, so we don't quote by text. The free consult gets you exact options.",
    process: "The virtual consult is a free video call of about 30 minutes. No one needs to come to the house.",
    credentials: "Northfield Roofing is a registered New Jersey home improvement contractor. A team member can send our registration details.",
  },
};

export function simLead(index = 1, overrides: Partial<LeadFacts> = {}): LeadFacts {
  return {
    leadId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    firstName: "Dana",
    phoneE164: `+1609555${String(1000 + index)}`,
    smsConsent: true,
    suppressed: false,
    isTest: false,
    humanOwned: false,
    existingCustomer: false,
    activeBooking: null,
    ...overrides,
  };
}

export class World {
  now = new Date(SIM_NOW);
  capacity = new Map<string, number>(Object.values(SLOT).map((slot) => [slot, 1]));
  bookings = new Map<string, {appointmentId: string; startsAt: string}>();
  calendarDown = false;
  bookingDown = false;
  suppressed = new Set<string>();
  stops: {leadId: string; reason: string}[] = [];
  handoffs: {leadId: string; reason: HandoffReason; urgent: boolean}[] = [];
  sent: {leadId: string; body: string; key: string}[] = [];
  drafts: {leadId: string; body: string}[] = [];
  sessions = new Map<string, SessionState>();
  turns = new Map<string, TurnRecord>();
  reserveCalls = 0;
  private keys = new Map<string, ReserveOutcome>();
  private appointmentSeq = 0;

  openSlots(excludeAppointmentId: string | null = null): string[] {
    const freed = [...this.bookings.values()].find((booking) => booking.appointmentId === excludeAppointmentId)?.startsAt;
    return [...this.capacity.entries()]
      .filter(([slot, left]) => (left > 0 || slot === freed) && new Date(slot) > this.now)
      .map(([slot]) => slot)
      .sort();
  }

  take(slot: string) {
    this.capacity.set(slot, 0);
  }

  seedBooking(lead: LeadFacts, slot: string) {
    const booking = {appointmentId: `appt-${++this.appointmentSeq}`, startsAt: slot};
    this.bookings.set(lead.leadId, booking);
    this.take(slot);
    return booking;
  }

  private book(leadId: string, startsAt: string, key: string, replace: boolean): ReserveOutcome {
    this.reserveCalls += 1;
    const seen = this.keys.get(key);
    if (seen) return seen;
    if (this.bookingDown) return {status: "unavailable", detail: "calendar write failed"};
    const current = this.bookings.get(leadId);
    if (current && !replace) return {status: "unavailable", detail: "lead already has an active booking"};
    if ((this.capacity.get(startsAt) ?? 0) < 1) return {status: "slot_taken"};
    this.capacity.set(startsAt, (this.capacity.get(startsAt) ?? 0) - 1);
    if (current && replace) this.capacity.set(current.startsAt, (this.capacity.get(current.startsAt) ?? 0) + 1);
    const outcome: ReserveOutcome = {status: "booked", appointmentId: current?.appointmentId ?? `appt-${++this.appointmentSeq}`, startsAt};
    this.bookings.set(leadId, {appointmentId: outcome.appointmentId, startsAt});
    this.keys.set(key, outcome);
    return outcome;
  }

  ports(interpreter: Interpreter = ruleInterpreter): AgentPorts {
    return {
      now: () => this.now,
      interpreter,
      findTurn: async (companyId, providerSid) => this.turns.get(`${companyId}:${providerSid}`) ?? null,
      loadSession: async (companyId, phone) => this.sessions.get(`${companyId}:${phone}`) ?? null,
      saveTurn: async (phone, turn) => {
        this.turns.set(`${turn.companyId}:${turn.providerSid}`, turn);
        if (turn.mode !== "off") this.sessions.set(`${turn.companyId}:${phone}`, turn.stateAfter);
      },
      listSlots: async (_leadId, excludeAppointmentId) => {
        if (this.calendarDown) throw new Error("calendar unavailable");
        return this.openSlots(excludeAppointmentId).map((startsAt) => ({startsAt}));
      },
      reserve: async (leadId, startsAt, key) => {
        // Yield so two homeowners can race for the same time.
        await Promise.resolve();
        return this.book(leadId, startsAt, key, false);
      },
      reschedule: async (leadId, _appointmentId, startsAt, key) => this.book(leadId, startsAt, key, true),
      cancel: async (leadId): Promise<CancelOutcome> => {
        if (this.bookingDown) return {status: "unavailable", detail: "calendar write failed"};
        const current = this.bookings.get(leadId);
        if (current) {
          this.capacity.set(current.startsAt, (this.capacity.get(current.startsAt) ?? 0) + 1);
          this.bookings.delete(leadId);
        }
        return {status: "cancelled"};
      },
      suppress: async (_companyId, phone) => {
        this.suppressed.add(phone);
      },
      stopLead: async (_companyId, leadId, reason) => {
        this.stops.push({leadId, reason});
      },
      handoff: async ({leadId, reason, urgent}) => {
        this.handoffs.push({leadId, reason, urgent});
      },
      send: async ({leadId, body, idempotencyKey}) => {
        if (!this.sent.some((message) => message.key === idempotencyKey)) this.sent.push({leadId, body, key: idempotencyKey});
      },
      saveDraft: async ({leadId, body}) => {
        this.drafts.push({leadId, body});
      },
    };
  }
}
