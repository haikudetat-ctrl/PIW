// Appointment-setting conversation engine: shared types.
//
// The engine answers a homeowner's inbound text. A language interpreter only
// labels what the homeowner said. Everything that changes the world (offering
// times, reserving, cancelling, suppressing, handing off) is decided by the
// deterministic policy in policy.ts and executed through the ports below.

export const AGENT_MODES = ["off", "shadow", "draft", "auto"] as const;
/** off: ignore. shadow: decide and record, change nothing. draft: record a reply for a person to approve. auto: act. */
export type AgentMode = (typeof AGENT_MODES)[number];

export const INTENTS = [
  "opt_out",
  "wrong_number",
  "not_interested",
  "book",
  "pick_slot",
  "affirm",
  "decline",
  "reschedule",
  "cancel_appointment",
  "ask_price",
  "ask_financing",
  "ask_warranty",
  "ask_credentials",
  "ask_who",
  "ask_process",
  "ask_insurance",
  "emergency",
  "angry",
  "legal_threat",
  "wants_human",
  "not_owner",
  "out_of_area",
  "service_other",
  "existing_customer",
  "other_language",
  "injection",
  "acknowledge",
  "unclear",
] as const;
export type Intent = (typeof INTENTS)[number];

export type Interpretation = {
  intent: Intent;
  /** 0..1. The policy treats anything under the company threshold as unclear. */
  confidence: number;
  service?: "roofing" | "solar" | "both";
  appointmentType?: "virtual" | "in_home";
  /** Two-letter US state the homeowner says the property is in. */
  statedState?: string;
  language?: "en" | "es" | "other";
};

export type InterpreterInput = {
  text: string;
  stage: Stage;
  offeredCount: number;
  hasActiveBooking: boolean;
};

export type InterpreterUsage = {kind: string; inputTokens: number; outputTokens: number; fellBack: boolean};

export interface Interpreter {
  interpret(input: InterpreterInput): Promise<{interpretation: Interpretation; usage: InterpreterUsage}>;
}

export const STAGES = ["idle", "offered", "awaiting_confirm", "booked", "handed_off", "closed"] as const;
export type Stage = (typeof STAGES)[number];

export type SessionState = {
  stage: Stage;
  /** Start instants (ISO) last offered to the homeowner, in the order shown. */
  offered: string[];
  /** A homeowner-proposed time that is open and waiting for a yes. */
  pendingSlot: string | null;
  /** True while the offered times are for moving an existing appointment. */
  rescheduling: boolean;
  unclearStreak: number;
  injectionCount: number;
  /** Automated replies sent (or drafted) per local day, keyed YYYY-MM-DD. */
  repliesByDay: Record<string, number>;
};

export const EMPTY_SESSION: SessionState = {
  stage: "idle",
  offered: [],
  pendingSlot: null,
  rescheduling: false,
  unclearStreak: 0,
  injectionCount: 0,
  repliesByDay: {},
};

export const HANDOFF_REASONS = [
  "emergency",
  "angry",
  "legal_threat",
  "wants_human",
  "in_home_request",
  "no_availability",
  "calendar_unavailable",
  "booking_failed",
  "booking_approval",
  "unanswered_question",
  "existing_customer",
  "language",
  "unclear",
  "reply_limit",
  "no_consent_on_file",
  "do_not_call_request",
  "possible_injection",
  "insurance",
  "service_not_offered",
] as const;
export type HandoffReason = (typeof HANDOFF_REASONS)[number];

export type KnowledgeKey =
  | "price"
  | "financing"
  | "warranty"
  | "credentials"
  | "who"
  | "process"
  | "insurance"
  | "service_not_offered";

export type CompanyAgentConfig = {
  companyId: string;
  companyName: string;
  mode: AgentMode;
  timezone: string;
  quietStartHour: number;
  quietEndHour: number;
  /** Two-letter states the company serves. A stated state outside this list disqualifies. */
  serviceStates: string[];
  languages: ("en" | "es")[];
  minConfidence: number;
  maxRepliesPerDay: number;
  maxUnclear: number;
  slotsToOffer: number;
  /** Company-approved answers. A missing key means a person answers, never the engine. */
  knowledge: Partial<Record<KnowledgeKey, string>>;
};

export type LeadFacts = {
  leadId: string;
  firstName: string;
  phoneE164: string;
  smsConsent: boolean;
  suppressed: boolean;
  isTest: boolean;
  /** A setter holds the lead, or a person paused automation for this number. */
  humanOwned: boolean;
  existingCustomer: boolean;
  activeBooking: {appointmentId: string; startsAt: string} | null;
};

export type SlotOffer = {startsAt: string};

export type ReserveOutcome =
  | {status: "booked"; appointmentId: string; startsAt: string}
  | {status: "slot_taken"}
  | {status: "unavailable"; detail: string};

export type CancelOutcome = {status: "cancelled"} | {status: "unavailable"; detail: string};

export type AgentAction =
  | {type: "suppress"; reason: string}
  | {type: "stop_lead"; reason: string}
  | {type: "handoff"; reason: HandoffReason; urgent: boolean}
  | {type: "reserve"; startsAt: string; outcome: ReserveOutcome}
  | {type: "reschedule"; startsAt: string; outcome: ReserveOutcome}
  | {type: "cancel"; outcome: CancelOutcome};

export type ReplyDisposition = "none" | "sent" | "drafted" | "shadow" | "deferred_quiet_hours";

export type TurnRecord = {
  providerSid: string;
  companyId: string;
  leadId: string;
  mode: AgentMode;
  inbound: string;
  interpretation: Interpretation | null;
  usage: InterpreterUsage | null;
  /** Why the engine stood down before deciding, when it did. */
  gate: string | null;
  actions: AgentAction[];
  replyKey: string | null;
  reply: string | null;
  replyDisposition: ReplyDisposition;
  stateBefore: SessionState;
  stateAfter: SessionState;
  latencyMs: number;
  at: string;
};

export type AgentPorts = {
  now(): Date;
  interpreter: Interpreter;
  /** Returns the earlier record when this provider message was already handled. */
  findTurn(companyId: string, providerSid: string): Promise<TurnRecord | null>;
  loadSession(companyId: string, phoneE164: string): Promise<SessionState | null>;
  /** Stores the turn and the new session state together. */
  saveTurn(phoneE164: string, turn: TurnRecord): Promise<void>;
  /** Authoritative open times for this lead. Throws when the calendar cannot be read. */
  listSlots(leadId: string, excludeAppointmentId: string | null): Promise<SlotOffer[]>;
  reserve(leadId: string, startsAt: string, idempotencyKey: string): Promise<ReserveOutcome>;
  reschedule(leadId: string, appointmentId: string, startsAt: string, idempotencyKey: string): Promise<ReserveOutcome>;
  cancel(leadId: string, appointmentId: string, idempotencyKey: string): Promise<CancelOutcome>;
  suppress(companyId: string, phoneE164: string, reason: string): Promise<void>;
  stopLead(companyId: string, leadId: string, reason: string): Promise<void>;
  handoff(input: {companyId: string; leadId: string; reason: HandoffReason; urgent: boolean; note: string}): Promise<void>;
  /** Only called in auto mode, after every gate. */
  send(input: {companyId: string; leadId: string; body: string; idempotencyKey: string}): Promise<void>;
  saveDraft(input: {companyId: string; leadId: string; body: string; providerSid: string}): Promise<void>;
};
