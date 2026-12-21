# Booking agent

The booking agent answers a homeowner's text and, where it safely can, books a virtual consult. Design and evidence: `docs/superpowers/specs/2026-12-05-booking-agent-design.md`. Evaluation: `docs/qa/2026-12-05-booking-agent-evaluation.md`.

## State of this release

Built and tested in memory: the engine (`src/modules/booking-agent`), a rule interpreter, an optional model interpreter adapter, and a 149-conversation synthetic suite.

Written, not executed: migration `20261205120000_booking_agent.sql` and `supabase/tests/booking-agent.test.sql`. This environment has no Docker, so `npm run db:test` and `npm run db:types` were not run. Run both before merging and commit the regenerated `src/lib/database.types.ts`.

Not built: Supabase adapters for the engine's ports, the call from `/api/twilio/sms`, the drafts screen, and everything in the design's gap table. No route, worker or page imports the engine. Merging this changes no behaviour.

There is no environment variable. The switch is `booking_agent_settings.mode` per company, default `off`. Outbound still also requires `SMS_ENABLED` and the company's SMS setting.

## Run the evaluation

```
npx vitest run src/modules/booking-agent
AGENT_EVAL_REPORT=1 npx vitest run src/modules/booking-agent/sim
```

The second command rewrites the evaluation report. Run it after any change to the interpreter, policy, wording or a model prompt, and read the Failures section. To evaluate a model, pass an interpreter built with `createModelInterpreter` to `runScenario` and compare the two reports. The suite uses a fictional company and sends nothing.

Add a scenario to `sim/scenarios.ts` for every real conversation the engine gets wrong once shadow mode is running. Never paste a real homeowner's name, number or address into the suite.

## Sandbox walk-through

`src/modules/booking-agent/sim/world.ts` is the sandbox: an in-memory calendar with eight open times, a suppression list, a setter queue and a message outbox. A short script or test can drive it:

```ts
const world = new World();
const ports = world.ports();
await handleInboundText({providerSid: "SM-1", text: "yes"}, SIM_COMPANY, simLead(1), ports);
await handleInboundText({providerSid: "SM-2", text: "tuesday at 2"}, SIM_COMPANY, simLead(1), ports);
await handleInboundText({providerSid: "SM-3", text: "yes"}, SIM_COMPANY, simLead(1), ports);
console.log(world.sent, world.bookings, world.handoffs);
```

Set `world.calendarDown`, `world.bookingDown` or `world.take(SLOT.tue14)` to rehearse failures.

## What it will and will not do

It will: offer open virtual times, book the one the homeowner picks, move or cancel an existing virtual consult, give the company's approved answer to a common question, and hand everything else to a person with a reason.

It will not: text first; quote a price, term, warranty or credential that the company has not approved in writing; book in-home visits; say "booked" before the calendar confirms; reply to someone who opted out, who has no consent on file, or whom a setter is working; keep going after two messages it cannot understand.

It hands off, and says so to the homeowner unless noted: emergency (urgent), anger (silent), legal threat (silent, number suppressed), request for a call, in-home request, insurance, a service the company may not offer, existing customer, Spanish, no open times, calendar or booking failure, unanswered question, daily reply limit.

## Modes

| Mode | Suppress and hand off | Book, move, cancel | Reply |
| --- | --- | --- | --- |
| off | no | no | no |
| shadow | recorded only | recorded only | recorded only |
| draft | yes | proposed to a person | drafted for a person |
| auto | yes | yes | sent, or held during quiet hours |

Do not move a company to `auto` until every item in section 6 and section 14 of the design is closed and the client has approved in writing.

## Guide for the client (draft, for when a mode is switched on)

**What this is.** When a homeowner texts your company number, the assistant reads the text and does one of three things: answers with wording you approved, offers and books a virtual consult on your real calendar, or passes the conversation to your team with the reason.

**What you control.** The answers it may give (price, financing, warranty, credentials, insurance, services you do not offer). If you have not approved an answer, it does not make one up; it passes the question to your team. Your service area. Whether it only suggests replies for your team to approve, or sends them itself.

**What you will see.** A list that starts with what needs a person now: urgent messages, bookings that failed, replies waiting for approval. Below that, what it handled without help. Every message it sent and every decision is kept and can be opened.

**What it never does.** It never texts someone first. It never keeps texting after "stop", in any wording. It never tells a homeowner they are booked unless the appointment exists. It never promises a price.

**When to step in.** Open any conversation and take it over. Once a person takes a conversation, the assistant stays out of it.

**How to turn it off.** Ask 2Stack, or set the mode to off in settings once that screen exists. It stops at the next message.

## Rollback

Set the company's mode to `off`. Keep the tables; the ledger is evidence. Do not delete turns or drafts.
