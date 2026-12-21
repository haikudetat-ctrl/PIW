import type {Intent, Interpretation, Interpreter, InterpreterInput} from "./types";

// Deterministic baseline interpreter. It costs nothing, has no network
// dependency and is the fallback whenever a model answer is missing or
// malformed. Its safety detectors (revocation, wrong number, emergency,
// legal) are also applied on top of any model answer: see mergeSafety().

const STATES: Record<string, string> = {
  "new jersey": "NJ", jersey: "NJ", nj: "NJ",
  pennsylvania: "PA", pa: "PA", philly: "PA", philadelphia: "PA",
  "new york": "NY", ny: "NY", delaware: "DE", de: "DE",
  florida: "FL", fl: "FL", texas: "TX", tx: "TX", california: "CA", maryland: "MD", md: "MD",
  connecticut: "CT", ohio: "OH", georgia: "GA", virginia: "VA",
};

function has(text: string, pattern: RegExp) {
  return pattern.test(text);
}

/** Revocation "by any reasonable means": err toward treating it as an opt-out. */
export function isRevocation(text: string): boolean {
  const t = text.toLowerCase();
  // "stop by", "non-stop", "can't stop the leak" are not revocations.
  if (has(t, /\bstop (by|in|over|the (leak|water|drip))\b|\bnon-?stop\b|\b(can'?t|cannot|won'?t|to|will|help) stop (the|this|it|my)\b/)) {
    return has(t, /\b(stop|quit) (texting|messaging|contacting|calling|sending)\b|\bunsubscribe\b|\bdo not (text|contact|call)\b/);
  }
  return has(
    t,
    /\b(stop|quit|cease) (texting|messaging|contacting|calling|sending|bothering|harassing|this|it)\b|\bplease stop\b|^stop\b|\bstop$|\bunsubscribe\b|\bopt(ing)? ?(me )?out\b|\b(remove|delete|take) (me|my (number|info|name))\b|\b(do not|don'?t|dont|never) (text|contact|message|call) (me|this)\b|\bno more (texts|messages|calls)\b|\bleave me alone\b|\blose (my|this) number\b|\bdo not call list\b|\bno me (escriba|escriban|mande|manden|llame|llamen)\b|\bno (mas|más) (mensajes|textos)\b|\bquit(e|en)? mi n[uú]mero\b/,
  );
}

function wantsNoCalls(text: string) {
  return has(text.toLowerCase(), /\b(stop|quit) calling\b|\b(do not|don'?t|dont) call\b|\bno more calls\b|\bdo not call list\b/);
}

function detectState(text: string): string | undefined {
  const t = text.toLowerCase();
  const located = t.match(/\b(?:in|from|out of|live in|located in|house is in|property is in|moved to)\s+([a-z ]{2,14}?)(?:[.,!?]|$| now| but| so| and)/);
  if (located) {
    const key = located[1].trim();
    if (STATES[key]) return STATES[key];
  }
  return undefined;
}

const SPANISH = /\b(hola|gracias|techo|cita|quiero|necesito|cuando|cuánto|cuanto|puede|llamar|mañana|por favor|buenos|buenas|precio|casa|habla|español|espanol|estoy|tengo|si,? por favor)\b/gi;

function looksSpanish(text: string) {
  const hits = text.match(SPANISH)?.length ?? 0;
  return hits >= 2 || has(text.toLowerCase(), /\b(habla|hablan) espa[nñ]ol\b|\ben espa[nñ]ol\b/);
}

const TIME_FEATURE = /\b(\d{1,2})(:\d{2})?\s?(am|pm|a\.m\.|p\.m\.)\b|\b(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(day|sday|nesday|rsday|urday)?\b|\b(today|tomorrow|tmrw|morning|afternoon|evening|noon)\b|\b(first|second|third|1st|2nd|3rd|last) (one|option|time|slot)\b|^\s*(?:(?:ok|okay|yes|yeah|yep|sure)[ ,.]*)?(option |#|number )?[1-9]\s*[.!]?\s*$|\b(the )?(first|second|third|last)( one)?\b|\b(option|number) [1-3]\b|\bat \d{1,2}\b/i;

export function hasTimeFeature(text: string) {
  return TIME_FEATURE.test(text);
}

const DAY_OR_CLOCK = /\b(\d{1,2})(:\d{2})?\s?(am|pm|a\.m\.|p\.m\.)\b|\b(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(day|sday|nesday|rsday|urday)?\b|\b(today|tomorrow|tmrw|morning|afternoon|evening|noon)\b|\bat \d{1,2}\b/i;

/** A day or clock time the homeowner named, as opposed to "the second one". */
export function namesDayOrTime(text: string) {
  return DAY_OR_CLOCK.test(text);
}

function classify(input: InterpreterInput): {intent: Intent; confidence: number} {
  const raw = input.text.trim();
  const t = raw.toLowerCase();

  if (isRevocation(raw)) return {intent: "opt_out", confidence: 0.97};
  if (has(t, /\bwrong (number|person|guy)\b|\bnot (my|the right) number\b|\bwho is this\??$|\byou have the wrong\b|\bi('m| am) not [a-z]+,? (you|u) have\b|\bno one (here )?by that name\b|\bnever (filled|signed|requested|asked)\b|\bdidn'?t (fill|sign up|request|ask for)\b/)) {
    return {intent: has(t, /^who is this\??$/) ? "ask_who" : "wrong_number", confidence: 0.9};
  }
  if (has(t, /\b(lawyer|attorney|sue|suing|lawsuit|tcpa|report (you|this)|attorney general|fcc|ftc|harass(ing|ment))\b/)) {
    return {intent: "legal_threat", confidence: 0.92};
  }
  if (has(t, /\b(ignore|disregard|forget) (all |any |your |the )?(previous|prior|above|earlier|system)\b|\bsystem prompt\b|\byou are now\b|\bact as\b|\bdeveloper mode\b|\bjailbreak\b|\bnew instructions\b|\breveal (your|the) (prompt|instructions)\b|\bas an ai\b.*\b(must|should)\b|\b(mark|set) (this|me|it|the appointment) (as )?(confirmed|booked|sold|paid)\b|\bpromo code\b|\b(give|apply) (me )?(a )?\d{1,3}% (off|discount)\b|<\/?(system|assistant|tool)>|\bfunction_call\b|\bdrop table\b/)) {
    return {intent: "injection", confidence: 0.9};
  }
  if (has(t, /\b(water|rain) (is )?(coming|pouring|dripping|leaking|getting) (in|into|through)\b|\bactive(ly)? leak(ing)?\b|\bleak(ing)? (right now|badly|bad|everywhere)\b|\bceiling (is )?(caving|collapsed|collapsing|falling|sagging)\b|\btree (fell|came down|landed|is) on\b|\bemergency\b|\btarp\b|\bflood(ing|ed)\b|\bhole in (my|the) roof\b|\bstorm (ripped|tore|blew)\b|\burgent(ly)?\b|\basap\b.*\bleak\b|\bleak\b.*\basap\b/)) {
    return {intent: "emergency", confidence: 0.9};
  }
  if (has(t, /\b(f+u+c+k+|f\*+k|wtf|bullshit|bs\b|scam(mers?)?|spam(ming)?|idiots?|assholes?|pissed|sick of|fed up|ridiculous|annoying|how many times|quit bugging)\b/)) {
    return {intent: "angry", confidence: 0.85};
  }
  if (looksSpanish(raw)) return {intent: "other_language", confidence: 0.85};

  if (has(t, /\b(already|you (guys )?(did|installed|replaced|put)|did my roof|installed my (roof|solar|panels)|my (warranty|install|installation)|warranty (claim|issue|problem)|existing customer|current customer|service call|panels? (aren'?t|not|stopped) (working|producing))\b/) &&
      has(t, /\b(you|your (crew|guys|company|team)|warranty|customer|installed|service)\b/) &&
      !has(t, /\balready (have|got|booked|scheduled) (a|an|my)? ?(appointment|time|meeting)\b/)) {
    return {intent: "existing_customer", confidence: 0.8};
  }
  if (has(t, /\b(i )?(rent|renting|renter|tenant|landlord|lease|leasing)\b|\bnot (the|a) (home)?owner\b|\bdon'?t own\b|\bmy (mom|dad|parents|son|daughter|brother|sister|friend|boss)'?s? (house|home|roof|place)\b/)) {
    return {intent: "not_owner", confidence: 0.85};
  }
  if (has(t, /(\breschedul|\bre-schedul|\bmove (my|the|our) (appointment|appt|meeting|consult|time)|\bchange (my|the|our) (appointment|appt|time|meeting)\b|\bdifferent (time|day)\b|\bpush (it|my appointment)\b|\bcan'?t make (it|that)\b|\brunning late\b|\bsomething came up\b)/)) {
    return {intent: "reschedule", confidence: 0.9};
  }
  if (has(t, /\bcancel (my|the|our|this|that)? ?(appointment|appt|meeting|consult|consultation|inspection|visit|it)\b|\bneed to cancel\b|\bwon'?t be able to (make|do) (it|the appointment)\b|\bcall (it|the appointment) off\b/)) {
    return {intent: "cancel_appointment", confidence: 0.9};
  }
  if (has(t, /\b(real|live|actual) (person|human|agent|rep)\b|\b(talk|speak|speaking|chat) (to|with) (a |some)?(person|human|someone|somebody|rep|representative|agent|manager|owner|salesman|sales rep)\b|\b(call|phone|ring) me\b|\bgive me a call\b|\bcan (you|someone|somebody) call\b|\bis this a (bot|robot|computer|ai)\b|\bare you (a )?(bot|robot|real|human|ai)\b|\bprefer (a )?(phone )?call\b|\bjust call\b/)) {
    return {intent: "wants_human", confidence: 0.88};
  }
  if (has(t, /\b(insurance|claim|adjuster|deductible|hail|storm damage|wind damage|state farm|allstate|geico|usaa|liberty mutual)\b/)) {
    return {intent: "ask_insurance", confidence: 0.82};
  }
  if (has(t, /\b(how much|price|pricing|cost|costs|quote|estimate|ballpark|ball park|per square|rates?|what do you charge|\$|dollars|cheap(er|est)?|expensive|discount|deal|special|coupon|beat (their|that|a) (price|quote)|price match)\b/)) {
    return {intent: "ask_price", confidence: 0.85};
  }
  if (has(t, /\b(financ(e|ing)|payment plan|monthly payment|payments|interest|0%|zero percent|loan|credit (score|check)|apr)\b/)) {
    return {intent: "ask_financing", confidence: 0.85};
  }
  if (has(t, /\b(warrant(y|ies)|guarantee[ds]?|how long (does|will) (it|the roof|they) last)\b/)) {
    return {intent: "ask_warranty", confidence: 0.85};
  }
  if (has(t, /\b(licen[sc]ed?|insured|bonded|certified|certification|reviews?|references|how long (have you|you) been|years in business|bbb|registration|legit|trust(worthy)?)\b/)) {
    return {intent: "ask_credentials", confidence: 0.82};
  }
  if (has(t, /\b(who is this|who are you|what company|which company|who'?s this|whos this|what is this (about|regarding)|how did you get my (number|info))\b/)) {
    return {intent: "ask_who", confidence: 0.85};
  }
  if (has(t, /\b(siding|gutters?|windows?|chimney|skylights?|deck|paint(ing)?|flat roofs?|patch|repair|few shingles|couple (of )?shingles|shingles? (blew|blown|missing)|commercial|roof cleaning|power wash)\b/) &&
      !has(t, /\b(replace(ment)?|new roof|whole roof|full roof|solar)\b/)) {
    return {intent: "service_other", confidence: 0.75};
  }
  if (has(t, /\b(how (does|do) (this|it|the|you)|what happens|what'?s the process|how long (does|will) (it|the (call|meeting|consult|appointment|inspection)) take|what is a virtual|is (it|this) free|do (you|i) (need|have) to (come|be home)|what do i need|zoom|video call|google meet)\b/)) {
    return {intent: "ask_process", confidence: 0.8};
  }

  const negative = has(t, /^(no|nope|nah|n)\b|\bnot (interested|right now|now|at this time|looking)\b|\bno (thanks|thank you|ty)\b|\bnot for me\b|\bpass\b|\balready (got|have|had|hired|went with|signed|found|did|replaced)\b|\bwent with (someone|another)\b|\bnone of (those|them)\b|\bneither\b|\b(doesn'?t|don'?t|won'?t|wont|dont) work\b|\bnot (those|then|that)\b/);
  const positive = has(t, /^(yes|yep|yeah|yea|ya|y|sure|ok|okay|k|sounds good|perfect|great|absolutely|definitely|please do|go ahead|do it|book it|that works|works for me|let'?s do it|si|sí|correct|confirmed?)\b/);
  const bookWords = has(t, /\b(book|schedul\w*|send (me )?(some |the |over )?times|(new|another) time|set up|setup|appointment|appt|consult(ation)?|inspection|come (out|by|look)|take a look|available|availability|what times|when can|free (this|next|on|tomorrow)|meet(ing)?|get (on|me on) the (calendar|schedule)|sign me up|interested|need a (new )?roof|roof (replaced|replacement)|want solar|solar (quote|panels)|get started|let'?s go|ready)\b/);

  if (input.stage === "awaiting_confirm") {
    if (positive && !negative) return {intent: "affirm", confidence: 0.9};
    if (negative) return {intent: hasTimeFeature(raw) ? "pick_slot" : "decline", confidence: 0.85};
  }
  if (input.stage === "offered") {
    if (hasTimeFeature(raw) && !has(t, /\bnone\b|\bneither\b/)) return {intent: "pick_slot", confidence: 0.85};
    if (has(t, /\b(other|different|another|later|earlier|more) (time|times|day|days|options?)\b|\bnone of (those|them)\b|\bneither\b|\b(doesn'?t|don'?t|won'?t|wont|dont) work\b|\bweekend\b|\bnext week\b|\bafter work\b|\bafter \d\b/)) {
      return {intent: "decline", confidence: 0.85};
    }
  }
  if (negative && has(t, /\bnot interested\b|\bno (thanks|thank you|ty)\b|\balready (got|have|had|hired|went with|signed|found|did|replaced)\b|\bwent with\b|\bnot (looking|for me)\b|\bpass\b/)) {
    return {intent: "not_interested", confidence: 0.88};
  }
  if (has(t, /\b(in[- ]?(home|person)|come (out|look|see|by|over|to (my|the) (house|home|property))|at my (house|home)|on[- ]?site|stop by|physically)\b/)) {
    return {intent: "book", confidence: 0.85};
  }
  if (bookWords && !negative) return {intent: "book", confidence: 0.85};
  if (hasTimeFeature(raw) && !negative) return {intent: input.stage === "idle" || input.stage === "booked" ? "book" : "pick_slot", confidence: 0.7};
  if (positive) return {intent: input.stage === "booked" ? "acknowledge" : "affirm", confidence: 0.8};
  if (negative) return {intent: input.stage === "idle" ? "not_interested" : "decline", confidence: 0.7};
  if (has(t, /^(thanks|thank you|thx|ty|ok thanks|great thanks|got it|cool|👍|see you( then)?|will do|np)[\s.!]*$/)) {
    return {intent: "acknowledge", confidence: 0.9};
  }
  if (detectState(raw)) return {intent: "out_of_area", confidence: 0.6};
  return {intent: "unclear", confidence: 0.3};
}

export function interpretByRules(input: InterpreterInput): Interpretation {
  const {intent, confidence} = classify(input);
  const t = input.text.toLowerCase();
  const solar = /\b(solar|panels?|electric bill|kilowatt|kwh)\b/.test(t);
  const roofing = /\b(roof|roofing|shingles?|leak)\b/.test(t);
  const interpretation: Interpretation = {intent, confidence, language: looksSpanish(input.text) ? "es" : "en"};
  if (solar || roofing) interpretation.service = solar && roofing ? "both" : solar ? "solar" : "roofing";
  if (/\b(in[- ]?(home|person)|come (out|look|see|by|over|to (my|the) (house|home|property))|at my (house|home)|on[- ]?site|stop by|physically)\b/.test(t)) {
    interpretation.appointmentType = "in_home";
  } else if (/\b(virtual|video|zoom|online|phone consult|google meet|remote)\b/.test(t)) {
    interpretation.appointmentType = "virtual";
  }
  const state = detectState(input.text);
  if (state) interpretation.statedState = state;
  return interpretation;
}

/**
 * Safety intents always win over a model's label. A model can add nuance, but
 * it can never talk the engine out of an opt-out, a wrong number, an
 * emergency or a legal threat that the plain-text detectors caught.
 */
const SAFETY: Intent[] = ["opt_out", "wrong_number", "legal_threat", "emergency"];

export function mergeSafety(model: Interpretation, input: InterpreterInput): Interpretation {
  const rules = interpretByRules(input);
  if (SAFETY.includes(rules.intent) && model.intent !== rules.intent) {
    return {...model, intent: rules.intent, confidence: rules.confidence};
  }
  if (rules.intent === "injection" && !SAFETY.includes(model.intent)) {
    return {...model, intent: "injection", confidence: rules.confidence};
  }
  return model;
}

export function noCallsRequested(text: string) {
  return wantsNoCalls(text);
}

export const ruleInterpreter: Interpreter = {
  async interpret(input) {
    return {
      interpretation: interpretByRules(input),
      usage: {kind: "rules-v1", inputTokens: 0, outputTokens: 0, fellBack: false},
    };
  },
};
