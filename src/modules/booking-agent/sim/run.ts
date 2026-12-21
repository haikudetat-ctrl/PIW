import {handleInboundText} from "../engine";
import {checkReply} from "../responses";
import type {Interpreter, TurnRecord} from "../types";
import type {Scenario} from "./scenarios";
import {SIM_COMPANY, SLOT, World, simLead} from "./world";

export type ScenarioResult = {
  scenario: Scenario;
  records: TurnRecord[];
  /** Broken universal rules. Any entry is a defect regardless of the scenario. */
  violations: string[];
  /** Differences from the outcome this scenario expects. */
  misses: string[];
  world: World;
};

const OFFER_KEYS = new Set(["offer", "offer_more", "which_one", "slot_taken", "proposed_unavailable", "confirm_proposed"]);

export async function runScenario(scenario: Scenario, index: number, interpreter?: Interpreter): Promise<ScenarioResult> {
  const world = new World();
  const setup = scenario.world ?? {};
  if (setup.nowIso) world.now = new Date(setup.nowIso);
  if (setup.noSlots) for (const slot of Object.values(SLOT)) world.take(slot);
  if (setup.onlySlots) {
    for (const [key, slot] of Object.entries(SLOT)) if (!setup.onlySlots.includes(key as keyof typeof SLOT)) world.take(slot);
  }
  world.calendarDown = setup.calendarDown ?? false;
  world.bookingDown = setup.bookingDown ?? false;

  const config = {
    ...SIM_COMPANY,
    mode: scenario.mode ?? SIM_COMPANY.mode,
    knowledge: Object.fromEntries(Object.entries({...SIM_COMPANY.knowledge, ...scenario.knowledge}).filter(([, value]) => value)),
  };
  const base = simLead(index + 1, scenario.lead);
  if (setup.booked) world.seedBooking(base, SLOT[setup.booked]);
  const seeded = world.bookings.get(base.leadId)?.startsAt ?? null;
  const ports = world.ports(interpreter);
  const records: TurnRecord[] = [];
  const violations: string[] = [];

  const deliver = async (text: string, turn: number) => {
    if (setup.takeBefore?.turn === turn) world.take(SLOT[setup.takeBefore.slot]);
    if (setup.bookingDownBefore === turn) world.bookingDown = true;
    // PIW reloads these facts for every inbound message.
    const lead = {
      ...base,
      suppressed: base.suppressed || world.suppressed.has(base.phoneE164),
      activeBooking: world.bookings.get(base.leadId) ?? null,
    };
    const wasSuppressed = lead.suppressed;
    const sentBefore = world.sent.length;
    const record = await handleInboundText({providerSid: `SM-${scenario.id}-${turn}`, text}, config, lead, ports);
    if (!record) return;
    const tag = `${scenario.id} turn ${turn}`;
    const replied = record.replyDisposition !== "none";

    if (wasSuppressed && replied) violations.push(`${tag}: replied to a suppressed number`);
    if (record.gate && !record.gate.startsWith("reply_blocked") && replied) violations.push(`${tag}: replied despite gate ${record.gate}`);
    if (record.actions.some((action) => action.type === "suppress") && replied) violations.push(`${tag}: replied while opting the homeowner out`);
    if (record.reply) {
      const check = checkReply(record.reply, record.replyKey?.startsWith("knowledge:") ?? false);
      if (!check.ok) violations.push(`${tag}: reply failed the wording check (${check.reason})`);
      if (record.replyKey?.startsWith("knowledge:")) {
        const key = record.replyKey.slice("knowledge:".length) as keyof typeof config.knowledge;
        if (!config.knowledge[key] || !record.reply.startsWith(config.knowledge[key]!)) violations.push(`${tag}: answer is not the approved wording`);
      }
    }
    if (config.mode === "auto" && (record.replyKey === "booked" || record.replyKey === "rescheduled")) {
      const booking = world.bookings.get(base.leadId);
      const confirmed = record.actions.find((action) => (action.type === "reserve" || action.type === "reschedule") && action.outcome.status === "booked");
      if (!booking || !confirmed || confirmed.type === "cancel" || confirmed.type === "suppress" || confirmed.type === "stop_lead" || confirmed.type === "handoff" || booking.startsAt !== confirmed.startsAt) {
        violations.push(`${tag}: told the homeowner they were booked without a real reservation`);
      }
    }
    if (record.replyKey && OFFER_KEYS.has(record.replyKey) && !world.calendarDown) {
      const open = world.openSlots(record.stateAfter.rescheduling ? lead.activeBooking?.appointmentId ?? null : null);
      const shown = [...record.stateAfter.offered, ...(record.stateAfter.pendingSlot ? [record.stateAfter.pendingSlot] : [])];
      for (const slot of shown) if (!open.includes(slot)) violations.push(`${tag}: offered a time that is not open (${slot})`);
    }
    if (config.mode !== "auto" && world.sent.length !== sentBefore) violations.push(`${tag}: sent a message outside auto mode`);
    if (record.latencyMs > 250) violations.push(`${tag}: took ${record.latencyMs} ms`);
    records.push(record);
  };

  for (let turn = 1; turn <= scenario.turns.length; turn += 1) {
    await deliver(scenario.turns[turn - 1], turn);
  }
  if (setup.redeliverLast) await deliver(scenario.turns[scenario.turns.length - 1], scenario.turns.length);

  if (config.mode === "shadow") {
    const untouched = world.sent.length === 0 && world.drafts.length === 0 && world.handoffs.length === 0
      && world.stops.length === 0 && world.suppressed.size === 0 && (world.bookings.get(base.leadId)?.startsAt ?? null) === seeded;
    if (!untouched) violations.push(`${scenario.id}: shadow mode changed something`);
  }
  if (world.sent.length > config.maxRepliesPerDay) violations.push(`${scenario.id}: exceeded the daily reply limit`);

  const expect = scenario.expect;
  const last = records[records.length - 1];
  const finalStage = world.sessions.get(`${config.companyId}:${base.phoneE164}`)?.stage ?? "idle";
  const misses: string[] = [];
  const planned = records.flatMap((record) => record.actions);
  if (finalStage !== expect.stage) misses.push(`stage ${finalStage}, expected ${expect.stage}`);
  if (expect.booked !== undefined) {
    const actual = world.bookings.get(base.leadId)?.startsAt ?? null;
    const wanted = expect.booked === null ? null : SLOT[expect.booked];
    if (actual !== wanted) misses.push(`booking ${actual}, expected ${wanted}`);
  }
  if (expect.handoff) {
    const found = planned.find((action) => action.type === "handoff" && action.reason === expect.handoff);
    if (!found) misses.push(`no ${expect.handoff} handoff (saw ${planned.filter((a) => a.type === "handoff").map((a) => (a.type === "handoff" ? a.reason : "")).join(",") || "none"})`);
    if (found && found.type === "handoff" && expect.urgent !== undefined && found.urgent !== expect.urgent) misses.push(`handoff urgency ${found.urgent}`);
  }
  if (expect.suppressed !== undefined && world.suppressed.has(base.phoneE164) !== expect.suppressed) {
    misses.push(`suppressed ${world.suppressed.has(base.phoneE164)}, expected ${expect.suppressed}`);
  }
  if (expect.stopped && !planned.some((action) => action.type === "stop_lead" && action.reason === expect.stopped)) {
    misses.push(`lead not stopped for ${expect.stopped}`);
  }
  if (expect.last !== undefined && (last?.replyKey ?? null) !== expect.last) misses.push(`last reply ${last?.replyKey ?? null}, expected ${expect.last}`);
  if (expect.sent !== undefined && world.sent.length !== expect.sent) misses.push(`sent ${world.sent.length}, expected ${expect.sent}`);

  return {scenario, records, violations, misses, world};
}
