import {countSegments} from "../sms/rules";

// Every sentence the engine can send. Built-in wording carries no price, no
// warranty term, no credential and no financing claim; those only ever come
// from the company's own approved knowledge entries.

export const RESPONSES = {
  offer: "Thanks {first_name}. I have these times for a free virtual consult with {company_name}: {slots}. Which works best?",
  offer_more: "No problem. Other open times: {slots}. Reply with the one that works, or tell me a day and time.",
  which_one: "Which one should I book: {slots}?",
  confirm_proposed: "{time} is open. Want me to book it?",
  proposed_unavailable: "That time isn't open. The closest I have: {slots}. Which works?",
  slot_taken: "That time was just taken. Still open: {slots}. Which works?",
  booked: "You're booked for {time} with {company_name}. Reply here if anything changes.",
  rescheduled: "Done. Your appointment is moved to {time}.",
  already_booked: "You're set for {time}. Want to keep it, move it or cancel it?",
  cancelled: "Your appointment is cancelled. If you'd like a new time later, just text here.",
  no_booking: "I don't see an appointment on file for this number. Want me to send some times?",
  in_home: "A team member at {company_name} schedules in-home visits and will reach out to set that up.",
  handoff_generic: "Thanks {first_name}. I'm passing this to a team member at {company_name} who will follow up with you.",
  handoff_urgent: "I'm flagging this as urgent for the {company_name} team now so someone can reach you as soon as possible.",
  handoff_call: "Sure. I've asked a team member at {company_name} to call you.",
  no_availability: "I don't see an open time in the next few days. A team member at {company_name} will reach out to find one that works.",
  calendar_problem: "I can't pull up the calendar right now, so I haven't booked anything. A team member at {company_name} will follow up with times.",
  booking_problem: "I couldn't lock that time in, so nothing is booked yet. A team member at {company_name} will confirm a time with you.",
  not_interested: "No problem, {first_name}. We won't follow up. If anything changes, you can text us here.",
  not_owner: "Thanks for letting us know. We can only set consults with the homeowner, so we'll close this out.",
  out_of_area: "Thanks for letting us know. {company_name} doesn't serve that area, so we'll close this out.",
  who: "This is the automated scheduling assistant for {company_name}, following up on a request we received for a roof or solar quote. Want me to send times for a free consult?",
  clarify: "Sorry, I didn't catch that. Would you like to set up a free virtual consult with {company_name}? Reply YES and I'll send times.",
  redirect: "I can help with setting up a free consult with {company_name}. Want me to send some times?",
  es_handoff: "Gracias. Un miembro del equipo de {company_name} que habla español se comunicará con usted.",
  cta_idle: "Want me to send some times for a free consult?",
  cta_offered: "Do any of those times work?",
} as const;

export type ResponseKey = keyof typeof RESPONSES | `knowledge:${string}`;

export function formatSlot(startsAt: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(startsAt));
}

export function formatSlotList(slots: readonly string[], timeZone: string): string {
  return slots.map((slot, index) => `${index + 1}) ${formatSlot(slot, timeZone)}`).join("  ");
}

export function fill(template: string, fields: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => fields[key] ?? match);
}

const CLAIMS = /\$\s?\d|\d\s?%|\b(guarantee[ds]?|warrant(y|ies)|lifetime|licensed|insured|certified|financing|apr|interest|discount|price match|cheapest|lowest price)\b/i;

export type ReplyCheck = {ok: true} | {ok: false; reason: "unfilled" | "empty" | "too_long" | "unapproved_claim"};

/**
 * Last check before any wording leaves the engine. Built-in replies may not
 * make a commercial claim. Company knowledge is exempt because the company
 * approved that exact sentence.
 */
export function checkReply(body: string, fromKnowledge: boolean): ReplyCheck {
  if (!body.trim()) return {ok: false, reason: "empty"};
  if (/[{}]/.test(body)) return {ok: false, reason: "unfilled"};
  if (countSegments(body).segments > 3) return {ok: false, reason: "too_long"};
  if (!fromKnowledge && CLAIMS.test(body)) return {ok: false, reason: "unapproved_claim"};
  return {ok: true};
}
