import {addDays, zonedDateKey, zonedParts} from "../booking/zoned-time";

// Turns "the second one", "tues at 2" or "tomorrow morning" into exactly one
// of the candidate start times, or reports that it could not. A time is only
// ever chosen from the list it is given: the homeowner's words narrow real
// availability, they never create it.

export type SlotChoice = {kind: "one"; startsAt: string} | {kind: "ambiguous"; matches: string[]} | {kind: "none"};

const WEEKDAYS: [RegExp, number][] = [
  [/\bsun(day)?\b/, 0],
  [/\bmon(day)?\b/, 1],
  [/\btue(s|sday)?\b/, 2],
  [/\bwed(nesday)?\b/, 3],
  [/\bthu(r|rs|rsday)?\b/, 4],
  [/\bfri(day)?\b/, 5],
  [/\bsat(urday)?\b/, 6],
];

function ordinal(text: string): number | "last" | null {
  const bare = text.match(/^\s*(?:(?:ok|okay|yes|yeah|yep|sure)[ ,.]*)?(?:option |#|number )?([1-9])\s*[.!)]?\s*(?:please|pls|works|is good|is fine)?\s*[.!]?\s*$/);
  if (bare) return Number(bare[1]) - 1;
  const named = text.match(/\b(?:option|number|#)\s?([1-9])\b/);
  if (named) return Number(named[1]) - 1;
  if (/\b(first|1st)\b/.test(text)) return 0;
  if (/\b(second|2nd|middle)\b/.test(text)) return 1;
  if (/\b(third|3rd)\b/.test(text)) return 2;
  if (/\blast\b/.test(text)) return "last";
  return null;
}

type Clock = {hour12: number; minute: number; meridiem: "am" | "pm" | null};

function clock(text: string): Clock | null {
  if (/\bnoon\b/.test(text)) return {hour12: 12, minute: 0, meridiem: "pm"};
  const match = text.match(/\b(?:at |@ ?|around |by )?(\d{1,2})(?::(\d{2}))?\s?(am|pm|a\.m\.|p\.m\.|a|p)?\b/g);
  if (!match) return null;
  for (const piece of match) {
    const parts = piece.match(/(\d{1,2})(?::(\d{2}))?\s?(am|pm|a\.m\.|p\.m\.|a|p)?/);
    if (!parts) continue;
    const hour = Number(parts[1]);
    const minute = parts[2] ? Number(parts[2]) : 0;
    const meridiem = parts[3] ? (parts[3].startsWith("a") ? "am" : "pm") : null;
    const explicit = Boolean(parts[2] || parts[3] || /\b(at|@|around|by)\b/.test(piece));
    if (hour < 1 || hour > 12 || minute > 59 || !explicit) continue;
    return {hour12: hour, minute, meridiem};
  }
  return null;
}

export function resolveSlotChoice(rawText: string, candidates: readonly string[], timeZone: string, now: Date, ordered: boolean): SlotChoice {
  const text = rawText.toLowerCase();
  if (candidates.length === 0) return {kind: "none"};

  if (ordered) {
    const position = ordinal(text);
    if (position === "last") return {kind: "one", startsAt: candidates[candidates.length - 1]};
    if (position !== null) {
      return position < candidates.length ? {kind: "one", startsAt: candidates[position]} : {kind: "none"};
    }
  }

  const today = zonedDateKey(now, timeZone);
  const filters: ((startsAt: string) => boolean)[] = [];
  const weekday = WEEKDAYS.find(([pattern]) => pattern.test(text));
  if (weekday) filters.push((startsAt) => zonedParts(new Date(startsAt), timeZone).weekday === weekday[1]);
  if (/\b(tomorrow|tmrw|tmw)\b/.test(text)) filters.push((startsAt) => zonedDateKey(new Date(startsAt), timeZone) === addDays(today, 1));
  if (/\b(today|tonight)\b/.test(text)) filters.push((startsAt) => zonedDateKey(new Date(startsAt), timeZone) === today);

  const time = clock(text);
  if (time) {
    filters.push((startsAt) => {
      const parts = zonedParts(new Date(startsAt), timeZone);
      if (parts.minute !== time.minute) return false;
      if (time.meridiem) {
        const hour24 = (time.hour12 % 12) + (time.meridiem === "pm" ? 12 : 0);
        return parts.hour === hour24;
      }
      return parts.hour % 12 === time.hour12 % 12;
    });
  } else {
    if (/\bmorning\b/.test(text)) filters.push((startsAt) => zonedParts(new Date(startsAt), timeZone).hour < 12);
    if (/\bafternoon\b/.test(text)) filters.push((startsAt) => {
      const hour = zonedParts(new Date(startsAt), timeZone).hour;
      return hour >= 12 && hour < 17;
    });
    if (/\b(evening|tonight|after work)\b/.test(text)) filters.push((startsAt) => zonedParts(new Date(startsAt), timeZone).hour >= 17);
  }

  if (filters.length === 0) return {kind: "none"};
  const matches = candidates.filter((candidate) => filters.every((filter) => filter(candidate)));
  if (matches.length === 1) return {kind: "one", startsAt: matches[0]};
  if (matches.length === 0) return {kind: "none"};
  // "Tuesday" with two Tuesday times is a real question for the homeowner.
  return {kind: "ambiguous", matches};
}

/** Spread offers across days so the homeowner is not shown three times on one morning. */
export function pickOffers(slots: readonly string[], count: number, timeZone: string, skip: readonly string[] = []): string[] {
  const open = slots.filter((slot) => !skip.includes(slot));
  const chosen: string[] = [];
  const days = new Set<string>();
  for (const slot of open) {
    const day = zonedDateKey(new Date(slot), timeZone);
    if (days.has(day)) continue;
    days.add(day);
    chosen.push(slot);
    if (chosen.length === count) return chosen;
  }
  for (const slot of open) {
    if (chosen.length === count) break;
    if (!chosen.includes(slot)) chosen.push(slot);
  }
  return chosen.sort();
}
