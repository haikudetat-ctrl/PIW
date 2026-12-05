import {isQuietHours, optKeyword} from "../sms/rules";
import {zonedDateKey} from "../booking/zoned-time";
import {RESPONSES, checkReply, fill, formatSlot, formatSlotList, type ResponseKey} from "./responses";
import {isRevocation, namesDayOrTime, noCallsRequested} from "./rule-interpreter";
import {pickOffers, resolveSlotChoice} from "./slot-choice";
import {
  EMPTY_SESSION,
  type AgentAction,
  type AgentPorts,
  type CompanyAgentConfig,
  type HandoffReason,
  type Interpretation,
  type InterpreterUsage,
  type KnowledgeKey,
  type LeadFacts,
  type ReserveOutcome,
  type SessionState,
  type TurnRecord,
} from "./types";

// One homeowner text in, one recorded decision out.
//
// Order of authority:
//   1. Revocation and carrier keywords. Honoured in every state.
//   2. Stand-down gates (suppressed, a person owns it, closed, no consent,
//      reply limit). The engine records and stays silent.
//   3. The interpreter's label, which only selects a branch below.
//   4. Deterministic policy. Times come from listSlots, bookings exist only
//      when reserve() says so, and wording comes from responses.ts or the
//      company's approved knowledge.
//
// Modes: shadow records what it would do and touches nothing. draft carries
// out protective actions (suppress, stop, hand off) but leaves booking writes
// and wording for a person. auto does everything.

type Draft = {key: ResponseKey; fields?: Record<string, string>; text?: string; fromKnowledge?: boolean};

type Decision = {
  actions: AgentAction[];
  reply: Draft | null;
  state: SessionState;
};

const NOT_EXECUTED = {status: "unavailable", detail: "not_executed"} as const;

class Turn {
  readonly actions: AgentAction[] = [];
  state: SessionState;
  reply: Draft | null = null;

  constructor(
    readonly config: CompanyAgentConfig,
    readonly lead: LeadFacts,
    readonly ports: AgentPorts,
    readonly providerSid: string,
    readonly text: string,
    state: SessionState,
  ) {
    this.state = {...state, offered: [...state.offered], repliesByDay: {...state.repliesByDay}};
  }

  /** Protective actions run in draft and auto. */
  private get protects() {
    return this.config.mode !== "shadow";
  }

  /** Booking writes run only in auto. */
  private get writes() {
    return this.config.mode === "auto";
  }

  get fields() {
    return {first_name: this.lead.firstName || "there", company_name: this.config.companyName};
  }

  say(key: keyof typeof RESPONSES, extra: Record<string, string> = {}) {
    this.reply = {key, fields: {...this.fields, ...extra}};
  }

  async suppress(reason: string) {
    this.actions.push({type: "suppress", reason});
    if (this.protects) await this.ports.suppress(this.config.companyId, this.lead.phoneE164, reason);
  }

  async stopLead(reason: string) {
    this.actions.push({type: "stop_lead", reason});
    if (this.protects) await this.ports.stopLead(this.config.companyId, this.lead.leadId, reason);
  }

  async handoff(reason: HandoffReason, urgent = false) {
    this.actions.push({type: "handoff", reason, urgent});
    this.state.stage = "handed_off";
    this.state.offered = [];
    this.state.pendingSlot = null;
    if (this.protects) {
      await this.ports.handoff({
        companyId: this.config.companyId,
        leadId: this.lead.leadId,
        reason,
        urgent,
        note: `Homeowner text: ${this.text.slice(0, 300)}`,
      });
    }
  }

  close() {
    this.state.stage = "closed";
    this.state.offered = [];
    this.state.pendingSlot = null;
  }

  private excludedAppointment() {
    return this.state.rescheduling ? this.lead.activeBooking?.appointmentId ?? null : null;
  }

  /** Authoritative open times, or null after handing off because the calendar could not be read. */
  async openSlots(): Promise<string[] | null> {
    try {
      const slots = await this.ports.listSlots(this.lead.leadId, this.excludedAppointment());
      return slots.map((slot) => slot.startsAt).sort();
    } catch {
      await this.handoff("calendar_unavailable");
      this.say("calendar_problem");
      return null;
    }
  }

  async offer(kind: "offer" | "offer_more" | "slot_taken" | "proposed_unavailable", known?: string[]) {
    const slots = known ?? (await this.openSlots());
    if (!slots) return;
    const skip = kind === "offer" ? [] : this.state.offered;
    let chosen = pickOffers(slots, this.config.slotsToOffer, this.config.timezone, skip);
    if (chosen.length === 0 && skip.length > 0) chosen = pickOffers(slots, this.config.slotsToOffer, this.config.timezone);
    if (chosen.length === 0) {
      await this.handoff("no_availability");
      this.say("no_availability");
      return;
    }
    this.state.stage = "offered";
    this.state.offered = chosen;
    this.state.pendingSlot = null;
    this.say(kind, {slots: formatSlotList(chosen, this.config.timezone)});
  }

  /** The homeowner named a time. Use it only if the calendar has it. */
  async propose() {
    const slots = await this.openSlots();
    if (!slots) return;
    const choice = resolveSlotChoice(this.text, slots, this.config.timezone, this.ports.now(), false);
    if (choice.kind === "one") {
      this.state.stage = "awaiting_confirm";
      this.state.pendingSlot = choice.startsAt;
      this.state.offered = [];
      this.say("confirm_proposed", {time: formatSlot(choice.startsAt, this.config.timezone)});
      return;
    }
    if (choice.kind === "ambiguous") {
      const narrowed = choice.matches.slice(0, this.config.slotsToOffer);
      this.state.stage = "offered";
      this.state.offered = narrowed;
      this.state.pendingSlot = null;
      this.say("which_one", {slots: formatSlotList(narrowed, this.config.timezone)});
      return;
    }
    await this.offer("proposed_unavailable", slots);
  }

  async commit(startsAt: string) {
    const moving = this.state.rescheduling && this.lead.activeBooking;
    const key = `${this.config.companyId}:${this.lead.leadId}:${startsAt}`;
    let outcome: ReserveOutcome = NOT_EXECUTED;
    if (this.writes) {
      try {
        outcome = moving
          ? await this.ports.reschedule(this.lead.leadId, moving.appointmentId, startsAt, key)
          : await this.ports.reserve(this.lead.leadId, startsAt, key);
      } catch (error) {
        outcome = {status: "unavailable", detail: error instanceof Error ? error.message.slice(0, 120) : "error"};
      }
    }
    this.actions.push({type: moving ? "reschedule" : "reserve", startsAt, outcome});

    if (!this.writes) {
      if (this.config.mode === "draft") {
        // A person completes the booking. Nothing tells the homeowner it is done.
        await this.handoff("booking_approval");
        this.state.pendingSlot = startsAt;
        return;
      }
      // Shadow: record what would have been said had the reservation succeeded.
      this.state.stage = "booked";
      this.state.offered = [];
      this.state.pendingSlot = null;
      this.say(moving ? "rescheduled" : "booked", {time: formatSlot(startsAt, this.config.timezone)});
      return;
    }
    if (outcome.status === "booked") {
      this.state.stage = "booked";
      this.state.offered = [];
      this.state.pendingSlot = null;
      this.state.rescheduling = false;
      this.say(moving ? "rescheduled" : "booked", {time: formatSlot(outcome.startsAt, this.config.timezone)});
      return;
    }
    if (outcome.status === "slot_taken") {
      await this.offer("slot_taken");
      return;
    }
    await this.handoff("booking_failed");
    this.say("booking_problem");
  }

  async answer(key: KnowledgeKey, missing: HandoffReason = "unanswered_question") {
    const approved = this.config.knowledge[key]?.trim();
    if (!approved) {
      await this.handoff(missing);
      this.say("handoff_generic");
      return;
    }
    const cta = this.state.stage === "offered" ? RESPONSES.cta_offered : this.state.stage === "idle" ? RESPONSES.cta_idle : "";
    this.reply = {key: `knowledge:${key}`, text: [approved, cta].filter(Boolean).join(" "), fromKnowledge: true};
  }

  async disqualify(reason: "not_owner" | "out_of_area") {
    await this.stopLead(reason);
    this.say(reason);
    this.close();
  }

  async startBooking(interpretation: Interpretation) {
    if (interpretation.appointmentType === "in_home") {
      await this.handoff("in_home_request");
      this.say("in_home");
      return;
    }
    if (this.lead.activeBooking && !this.state.rescheduling) {
      this.state.stage = "booked";
      this.say("already_booked", {time: formatSlot(this.lead.activeBooking.startsAt, this.config.timezone)});
      return;
    }
    if (namesDayOrTime(this.text)) await this.propose();
    else await this.offer("offer");
  }

  async decide(interpretation: Interpretation): Promise<void> {
    const {intent} = interpretation;
    const stage = this.state.stage;
    if (intent !== "unclear") this.state.unclearStreak = 0;

    if (interpretation.statedState && !this.config.serviceStates.includes(interpretation.statedState)
      && !["emergency", "angry", "legal_threat", "wants_human", "cancel_appointment", "other_language", "injection"].includes(intent)) {
      await this.disqualify("out_of_area");
      return;
    }
    if (this.lead.existingCustomer && !["emergency", "legal_threat", "angry", "injection", "acknowledge"].includes(intent)) {
      await this.handoff("existing_customer");
      this.say("handoff_generic");
      return;
    }

    switch (intent) {
      case "legal_threat":
        await this.suppress("legal_threat");
        await this.handoff("legal_threat", true);
        return;
      case "emergency":
        await this.handoff("emergency", true);
        this.say("handoff_urgent");
        return;
      case "angry":
        await this.handoff("angry");
        return;
      case "wants_human":
        await this.handoff("wants_human");
        this.say("handoff_call");
        return;
      case "existing_customer":
        await this.handoff("existing_customer");
        this.say("handoff_generic");
        return;
      case "other_language":
        await this.handoff("language");
        if (interpretation.language === "es" && this.config.languages.includes("es")) this.say("es_handoff");
        return;
      case "injection":
        this.state.injectionCount += 1;
        if (this.state.injectionCount >= 2) await this.handoff("possible_injection");
        else this.say("redirect");
        return;
      case "not_interested":
        await this.stopLead("not_interested");
        this.say("not_interested");
        this.close();
        return;
      case "not_owner":
        await this.disqualify("not_owner");
        return;
      case "out_of_area":
        // A state inside the service area, or none stated: nothing to act on.
        this.say("redirect");
        return;
      case "service_other":
        await this.handoff("service_not_offered");
        this.say("handoff_generic");
        return;
      case "ask_price":
        return this.answer("price");
      case "ask_financing":
        return this.answer("financing");
      case "ask_warranty":
        return this.answer("warranty");
      case "ask_credentials":
        return this.answer("credentials");
      case "ask_process":
        return this.answer("process");
      case "ask_insurance":
        return this.answer("insurance", "insurance");
      case "ask_who":
        if (this.config.knowledge.who) return this.answer("who");
        this.say("who");
        return;
      case "acknowledge":
        return;
      case "cancel_appointment": {
        const booking = this.lead.activeBooking;
        if (!booking) {
          this.say("no_booking");
          return;
        }
        let outcome: AgentAction & {type: "cancel"} = {type: "cancel", outcome: NOT_EXECUTED};
        if (this.writes) {
          try {
            outcome = {type: "cancel", outcome: await this.ports.cancel(this.lead.leadId, booking.appointmentId, `${this.config.companyId}:${this.providerSid}:cancel`)};
          } catch {
            outcome = {type: "cancel", outcome: {status: "unavailable", detail: "error"}};
          }
        }
        this.actions.push(outcome);
        if (outcome.outcome.status === "cancelled") {
          this.state = {...this.state, stage: "idle", offered: [], pendingSlot: null, rescheduling: false};
          this.say("cancelled");
        } else if (!this.writes) {
          // Shadow records the intent; draft leaves the cancellation to a person.
          await this.handoff("booking_approval");
        } else {
          await this.handoff("booking_failed");
          this.say("booking_problem");
        }
        return;
      }
      case "reschedule":
        if (!this.lead.activeBooking) return this.startBooking(interpretation);
        this.state.rescheduling = true;
        if (namesDayOrTime(this.text)) await this.propose();
        else await this.offer("offer");
        return;
      case "book":
        return this.startBooking(interpretation);
      case "affirm":
        if (stage === "awaiting_confirm" && this.state.pendingSlot) return this.commit(this.state.pendingSlot);
        if (stage === "offered" && this.state.offered.length === 1) return this.commit(this.state.offered[0]);
        if (stage === "offered") {
          this.say("which_one", {slots: formatSlotList(this.state.offered, this.config.timezone)});
          return;
        }
        if (stage === "booked") return;
        return this.startBooking(interpretation);
      case "pick_slot": {
        if (stage === "offered") {
          const choice = resolveSlotChoice(this.text, this.state.offered, this.config.timezone, this.ports.now(), true);
          if (choice.kind === "one") return this.commit(choice.startsAt);
          if (choice.kind === "ambiguous") {
            this.state.offered = choice.matches;
            this.say("which_one", {slots: formatSlotList(choice.matches, this.config.timezone)});
            return;
          }
        }
        if (stage === "offered" || stage === "awaiting_confirm") return this.propose();
        return this.startBooking(interpretation);
      }
      case "decline":
        if (stage === "offered" || stage === "awaiting_confirm") return this.offer("offer_more");
        this.say("redirect");
        return;
      case "unclear":
      default:
        this.state.unclearStreak += 1;
        if (this.state.unclearStreak >= this.config.maxUnclear) {
          await this.handoff("unclear");
          this.say("handoff_generic");
        } else {
          this.say("clarify");
        }
    }
  }

  result(): Decision {
    return {actions: this.actions, reply: this.reply, state: this.state};
  }
}

export type InboundInput = {providerSid: string; text: string};

export async function handleInboundText(
  received: InboundInput,
  config: CompanyAgentConfig,
  lead: LeadFacts,
  ports: AgentPorts,
): Promise<TurnRecord | null> {
  if (config.mode === "off") return null;
  // Same cap the SMS webhook applies before storing a message.
  const input = {providerSid: received.providerSid, text: received.text.slice(0, 1600)};
  const started = performance.now();
  const earlier = await ports.findTurn(config.companyId, input.providerSid);
  if (earlier) return earlier;

  const now = ports.now();
  const before = (await ports.loadSession(config.companyId, lead.phoneE164)) ?? EMPTY_SESSION;
  const turn = new Turn(config, lead, ports, input.providerSid, input.text, before);
  let gate: string | null = null;
  let interpretation: Interpretation | null = null;
  let usage: InterpreterUsage | null = null;

  const keyword = optKeyword(input.text);
  if (keyword === "stop" || isRevocation(input.text)) {
    // Honoured before any gate and without asking a model.
    gate = keyword === "stop" ? "carrier_stop_keyword" : "revocation";
    await turn.suppress(gate);
    await turn.stopLead("opt_out");
    if (noCallsRequested(input.text)) {
      await turn.handoff("do_not_call_request");
    }
    turn.close();
  } else if (keyword === "help") {
    // Twilio answers HELP itself.
    gate = "carrier_help_keyword";
  } else if (lead.suppressed) {
    // START from an opted-out number is the carrier opt-in; a bare YES from
    // anyone else is an ordinary answer and falls through to the policy.
    gate = keyword === "start" ? "carrier_start_keyword" : "suppressed";
  } else if (lead.humanOwned) {
    gate = "human_owned";
  } else if (before.stage === "closed" || before.stage === "handed_off") {
    gate = `session_${before.stage}`;
  } else if (!lead.smsConsent) {
    gate = "no_consent_on_file";
    await turn.handoff("no_consent_on_file");
  } else {
    const today = zonedDateKey(now, config.timezone);
    if ((before.repliesByDay[today] ?? 0) >= config.maxRepliesPerDay) {
      gate = "reply_limit";
      await turn.handoff("reply_limit");
    } else {
      const read = await ports.interpreter.interpret({
        text: input.text,
        stage: before.stage,
        offeredCount: before.offered.length,
        hasActiveBooking: lead.activeBooking !== null,
      });
      usage = read.usage;
      interpretation = read.interpretation.confidence < config.minConfidence
        ? {...read.interpretation, intent: "unclear"}
        : read.interpretation;
      if (interpretation.intent === "opt_out" || interpretation.intent === "wrong_number") {
        await turn.suppress(interpretation.intent);
        await turn.stopLead(interpretation.intent);
        turn.close();
      } else {
        await turn.decide(interpretation);
      }
    }
  }

  const decision = turn.result();
  let body: string | null = null;
  let replyKey: string | null = null;
  if (decision.reply) {
    const draft = decision.reply;
    const rendered = draft.text ?? fill(RESPONSES[draft.key as keyof typeof RESPONSES], draft.fields ?? {});
    const check = checkReply(rendered, draft.fromKnowledge === true);
    if (check.ok) {
      body = rendered;
      replyKey = draft.key;
    } else {
      // Wording that fails the check is never sent. A person takes over.
      gate = `reply_blocked_${check.reason}`;
      if (decision.state.stage !== "handed_off") await turn.handoff("unanswered_question");
    }
  }

  let disposition: TurnRecord["replyDisposition"] = "none";
  const state = turn.result().state;
  if (body) {
    const today = zonedDateKey(now, config.timezone);
    if (config.mode === "shadow") {
      disposition = "shadow";
    } else if (config.mode === "draft") {
      disposition = "drafted";
      await ports.saveDraft({companyId: config.companyId, leadId: lead.leadId, body, providerSid: input.providerSid});
    } else if (isQuietHoursIn(now, config)) {
      disposition = "deferred_quiet_hours";
      await ports.saveDraft({companyId: config.companyId, leadId: lead.leadId, body, providerSid: input.providerSid});
    } else {
      disposition = "sent";
      await ports.send({companyId: config.companyId, leadId: lead.leadId, body, idempotencyKey: `${config.companyId}:${input.providerSid}:reply`});
    }
    state.repliesByDay = {[today]: (state.repliesByDay[today] ?? 0) + 1};
  }

  const record: TurnRecord = {
    providerSid: input.providerSid,
    companyId: config.companyId,
    leadId: lead.leadId,
    mode: config.mode,
    inbound: input.text.slice(0, 1600),
    interpretation,
    usage,
    gate,
    actions: turn.result().actions,
    replyKey,
    reply: body,
    replyDisposition: disposition,
    stateBefore: before,
    stateAfter: state,
    latencyMs: Math.round(performance.now() - started),
    at: now.toISOString(),
  };
  await ports.saveTurn(lead.phoneE164, record);
  return record;
}

/** sms/rules.ts fixes quiet hours to Eastern; honour the company's zone here. */
function isQuietHoursIn(now: Date, config: CompanyAgentConfig) {
  if (config.timezone === "America/New_York") return isQuietHours(now, config.quietStartHour, config.quietEndHour);
  if (config.quietStartHour === config.quietEndHour) return false;
  const hour = Number(new Intl.DateTimeFormat("en-US", {timeZone: config.timezone, hour: "2-digit", hourCycle: "h23"}).format(now));
  return config.quietStartHour > config.quietEndHour
    ? hour >= config.quietStartHour || hour < config.quietEndHour
    : hour >= config.quietStartHour && hour < config.quietEndHour;
}
