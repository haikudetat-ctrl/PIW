# Booking agent: replacing BookingBot's conversation layer inside PIW

**Status:** Draft for review. Nothing in this change is enabled, wired to a route, or deployed.
**Date:** 2026-12-05
**Builds on:** `2026-10-27-2stack-booking-product-design.md`, `2026-11-01-setter-assisted-virtual-booking-design.md`, `2026-11-02-approved-booking-texting-design.md`
**Naming:** "Chris" below is AllSeason's owner. 2Stack's Chris is "Christopher".

## 1. Discovery

Each finding is marked **V** (verified in a source) or **A** (assumption that needs confirming).

### 1.1 The system being replaced

| Finding | Mark | Source |
| --- | --- | --- |
| The vendor is BookingBot (also written Booking-Bot). | V | Fathom 2026-08-04 (call 772278550), 2026-11-03 (887411936), 2026-11-12 (900081346); internal access walkthrough, section 16 |
| Lead flow today: LeadConduit to LeadMaster, then to BookingBot (AI) and a Gmail list worked by the call center. | V | Fathom 2026-08-04 at 27:33 |
| Call center creates appointments in JobNimbus by hand. Sales reps create the job by hand after a sit. No-shows and cancellations sit on the JobNimbus calendar with no re-engagement. | V | Fathom 2026-08-04 at 08:40 to 11:43 |
| BookingBot's list price is $2,500 a month. AllSeason pays nothing because it is helping the vendor develop the product. | V | Fathom 2026-11-03 at 69:32 |
| BookingBot controls when a lead becomes visible to a setter, newest first. A setter clicks, the call is placed, the lead disappears until the owner's rules release it again. Setters never see the CRM. | V | Fathom 2026-11-03 at 35:07 |
| BookingBot ties one phone number to a lead and uses it for calls and texts. AllSeason has roughly a hundred numbers on the account. | V | same, 35:07 |
| BookingBot texts. It does not email. Its voice agents were tried and withdrawn. | V | same, 39:20 and 69:32 |
| Texting a new lead immediately led about 30% of them to opt out before anyone called. The text was moved to about 2 pm with a self-booking link. Chris may drop texting if opt-outs continue. | V | same, 39:20 and 69:32 |
| Lists age on a schedule: fresh for two weeks, a second list to about week six, then aged lists by year after 90 days. About 95% of sets happen in the first week. | V | same, 39:20 |
| What Chris likes: control of when leads appear, and one consistent number. | V | same, 69:32 |
| What Chris wants beyond it: voicemail drops, email, hidden queue so setters cannot cherry-pick, admin view of the buckets, a human-reviewed quote sent to unreached leads after 3 to 7 days with a bot following up on opens. | V | same, 35:07 to 53:32; Fathom 2026-11-05 at 38:31 to 43:29 |
| Chris's stated position: new leads are called by people. Texting and bots are for leads that people have not reached after a week or two. | V | same, 39:20 |
| New lead volume is about 35 a day. | V (estimate given in meeting) | Fathom 2026-11-05 at 05:02 |
| 2Stack was to receive BookingBot access and the written list rules. | V as an action item; receipt not found | Fathom 2026-11-03 action items; Slack #morning-report 2026-11-04 and 11-05 list it as still awaited |
| Reps see their appointment schedule in LeadMaster. | A | Christopher's notes, not found in a recording |
| How BookingBot decides to message, its message wording, and its results by source. | Unknown | No access to the product or its data from here |

The Fathom speaker labels in the 2026-11-03 recording are unreliable (long owner monologues are attributed to other attendees). Citations use timestamps, not names.

### 1.2 Baseline

PIW mirrors LeadMaster. From 2026-11-01 to 2026-12-04 there are 2,340 lead records: 1,981 at stage LEAD, 295 OPPORTUNITY, 49 LOST, 15 WON. If OPPORTUNITY and later mean an appointment was set, that is 359 of 2,340, about 15%. This is **A**: the stage meaning is not confirmed, and disposition, source and call-attempt fields are empty in the mirror, so the figure cannot be split by source, by service, or between BookingBot and the call center. Read-only LeadMaster API access was requested on 2026-12-04 and is the unblocker for a real baseline. No cost-per-booked or show-rate baseline exists yet.

### 1.3 Who owns what

| Responsibility | Today | Proposed |
| --- | --- | --- |
| Lead intake and vendor consent evidence | LeadConduit / ActiveProspect | Unchanged. PIW keeps the receipt. |
| First contact on a new lead | Call center | Call center, through the PIW setter queue. No automatic first text. |
| Answering a homeowner's text | BookingBot, then people | The engine, inside the limits below; people for everything else. |
| Authoritative virtual availability | Not in one place | PIW booking settings plus the shared Google calendar. |
| In-home availability | LeadMaster and people | Unchanged. PIW has no in-home capacity yet. |
| Production | JobNimbus | Unchanged. |

## 2. What PIW already has

| Capability | State in this repository | Reuse |
| --- | --- | --- |
| Two-way SMS per company through a Twilio subaccount, signed webhooks, status callbacks | Built (`src/modules/sms`, PR #82 lineage, `2stack-managed-texting.md`) | Transport for replies |
| Consent, STOP keywords, suppression list, quiet hours | Built (`rules.ts`, `send-lead-sms.ts`, `suppression_list`) | Every reply passes these |
| Approved templates, confirmation and reminder jobs, uncertainty handling, operator reconciliation | Built (`approved-*`, `sms_delivery_jobs`) | Confirmations and reminders stay here |
| Inbound reply pauses automation and opens one `sms_reply` task | Built (trigger in `20261102144726`) | The handoff path |
| Virtual booking with atomic reserve, reschedule, cancel, capacity, Google calendar busy time | Built (`src/modules/booking`) | The only way the engine books |
| Setter queue with claims, outcomes, callback clock | Built (`setter-queue.md`) | Where handoffs land |
| Event outbox, audit log, tenant RLS, company roles | Built | Ledger conventions followed |
| Any language model in the texting or booking path | Not present | New, optional, behind a port |
| Understanding a free-text reply | Not present | New: this change |
| Lead lists that age and release on the owner's rules | Partly (queue priority only) | Gap, not in this change |
| Voicemail drops, email cadence, in-home capacity, LeadMaster write-back | Not present | Gap, not in this change |

Production state on 2026-12-05 (read-only check of the PIW project): the setter queue is enabled, six templates are approved, and `company_sms_settings` has no row, so no AllSeason sender is bound and PIW has sent no customer text. An A2P campaign was approved on 2026-11-04; whether that registration is AllSeason's own brand in its own subaccount, as the managed-texting runbook requires, is **A**.

## 3. Workflow

### 3.1 Today

```mermaid
flowchart LR
  A[Lead form or vendor] --> B[LeadConduit]
  B --> C[LeadMaster]
  C --> D[BookingBot list and texts]
  C --> E[Gmail list]
  D --> F[Setter calls]
  E --> F
  F -->|set| G[Appointment typed into JobNimbus]
  G --> H[Sit]
  H -->|sold| I[Job typed into JobNimbus]
  G -.->|no-show or cancel| X[Nothing happens]
  F -.->|no answer| Y[Reappears by list rules]
```

Where leads stall: unreached leads after the first week; no-shows and cancellations; anything a rep does not write back; texts that prompt an opt-out before a call.

### 3.2 Proposed

```mermaid
flowchart TD
  T[Homeowner texts the company number] --> W[Signed webhook, existing]
  W --> S[Stored, STOP honoured, existing]
  S --> G{Engine gates}
  G -->|opt-out in any words| O[Suppress, stop lead, silence]
  G -->|suppressed, person owns it, no consent, limit| P[Record only, person follows up]
  G -->|clear| I[Interpreter labels the message]
  I --> D[Deterministic policy]
  D -->|needs times| C[Authoritative slots]
  D -->|homeowner picked| R[Atomic reserve]
  R -->|booked| M[Confirmation wording]
  R -->|taken| C
  R -->|failed| H[Handoff, says nothing is booked]
  D -->|question| K{Approved answer?}
  K -->|yes| M
  K -->|no| H
  D -->|emergency, anger, legal, language, in-home, existing customer| H
  M --> Q[Reply through existing consent, suppression and quiet-hour checks]
  H --> U[Setter queue]
  D --> L[Decision ledger]
```

## 4. Architecture decisions

**ADR-1. Hybrid: a model may label, only code may act.** Considered: a pure state machine (cheap, predictable, deaf to phrasing), a tool-calling agent (fluent, but it would hold the calendar, consent and suppression in its hands), and a hybrid. Chosen: hybrid. The interpreter returns one label from a closed list. The policy decides. Availability, reservations, consent, frequency limits, ownership, suppression and wording are code. A test drives the full suite with an interpreter that answers at random and confirms no rule breaks.

**ADR-2. The rule interpreter is the default and the fallback.** It costs nothing and cannot be down. A model interpreter is an adapter that takes a function, so the provider is a deployment choice and not a dependency of this module. Malformed, slow or extra output falls back to rules. Opt-out, wrong number, emergency and legal labels from the rules override the model. Opt-outs are detected before any model is called.

**ADR-3. No generated wording in the first release.** Replies come from a fixed library or from sentences the company approved. This gives up fluency for a guarantee: the engine cannot state a price, warranty, credential or financing term that nobody approved. A wording check runs on every reply and is the gate a later generated-wording release would have to pass.

**ADR-4. Reply-driven, not outreach-driven.** The engine answers texts. It does not start conversations. This contradicts the brief's "immediate inbound lead engagement", on purpose: AllSeason's own experience is that an immediate text cost about 30% of leads to opt-out, and its owner wants people on new leads. Outbound stays with the existing approved templates and their separate switch.

**ADR-5. Booking goes through the existing reservation transaction.** The engine never writes an appointment. It asks for open times and asks to reserve one. The homeowner is told "booked" only when the reservation returns booked.

**ADR-6. Four modes per company: off, shadow, draft, auto.** Shadow records and changes nothing. Draft carries out protective actions and leaves booking and wording to a person. Auto acts. Default is off.

**ADR-7. One decision record per inbound message, append-only.** It holds the label, the gate, the actions and their outcomes, the reply, state before and after, interpreter, tokens and latency. It is the audit trail, the evaluation data and the usage meter.

**ADR-8. Not built as a separate service.** Same reasoning as the October design: a second service would duplicate tenancy, consent and suppression.

## 5. Gap analysis

| Needed for a full BookingBot replacement | In this change | Notes |
| --- | --- | --- |
| Understand and answer inbound texts | Engine, tested in memory | Adapters to Supabase and the webhook are not written |
| Book, move and cancel from a text | Engine through ports | Virtual only |
| Approved answers per company | Schema | No editing screen |
| Decision ledger and usage view | Schema, pgTAP written | **Not run here: no Docker in this environment** |
| Draft approval screen, exception inbox | Not built | Design in section 8 |
| Owner-controlled lists that age and release | Not built | Needs Chris's written rules, requested 2026-11-03 |
| One number for calls and texts, click-to-call | Not built | Twilio voice or CallTools decision open |
| Voicemail drops | Not built | Consent question in section 6 |
| Email | Booking emails exist; cadence not built | |
| In-home capacity | Not built | LeadMaster is the schedule of record |
| No-show and cancellation recovery | Not built | Attendance recording exists in the October design only |
| LeadMaster and JobNimbus write-back | Not built | Read mirrors only |
| Historical replay against BookingBot conversations | Not possible yet | No access to its data |
| Spanish conversations | Handoff only | |

Found during the audit, not fixed here: `sms/rules.ts` fixes quiet hours to `America/New_York` for every company, which is wrong for a tenant in another zone. The engine works around it for its own replies.

## 6. Compliance and security

This is an engineering reading, not legal advice. Items marked **Counsel** need a lawyer or the client before any automatic reply is switched on.

| Topic | What the system does | Open item |
| --- | --- | --- |
| Consent to text | No reply without a recorded `sms_contact` consent. A homeowner texting first is not treated as consent. | **Counsel:** whether vendor-sourced consent language names AllSeason and covers automated texts. The FCC's one-to-one consent rule was vacated in January 2025, so the older written-consent standard applies, and the evidence still has to exist per lead. |
| Revocation | Any wording that reads as "stop" suppresses the number at once, before any other step, and the engine goes silent. Carrier keywords are honoured as before. | **Counsel:** the FCC's revised revocation rule took effect 2026-11-25 and changes how opt-outs carry across message types and lets a sender designate an opt-out method. Suppressing immediately is inside the ten-business-day limit; scope across calls and texts needs a decision. |
| "Stop calling" | Suppresses texts and opens a do-not-call task for a manager. PIW's suppression list is per channel and the dialer is outside PIW. | Who updates the dialer's list, and how fast. |
| Hours | Replies outside 8 am to 9 pm company time are held, not sent. | **Counsel:** whether a reply to a homeowner's own late text may go out at once. Held by default. |
| Frequency | Eight automatic replies per number per day, then a person. | Confirm against the registered campaign's stated volume. |
| A2P 10DLC | Uses the company's own registered sender. No number pooling. | Confirm AllSeason's own brand and campaign exist in its own subaccount and cover conversational replies, not only reminders. BookingBot's roughly one hundred numbers is a different model. |
| Voicemail drops | Not built. | **Counsel:** in the recording Chris says a voicemail needs no opt-out. The FCC ruled in 2022 that ringless voicemail to a mobile is a call that needs prior express consent. Do not build on the assumption that it is exempt. |
| Automated-assistant disclosure | The "who is this" reply says it is an automated scheduling assistant. | **Client:** approve the wording. |
| Personal data to a model | With the rule interpreter, none leaves PIW. A model interpreter would receive one message's text and three flags, no name, phone or address. | Provider data-handling terms before a model is chosen. Retention period for the ledger. |
| Prompt injection | The message is passed as data. The model has no tools and returns a label that a schema checks. The policy ignores instructions. Two attempts hand the conversation to a person. | |
| Tenant isolation | New tables have RLS, no member writes, and the recording function checks the lead belongs to the company. | pgTAP isolation tests are written and not yet run. |
| Kill switches | Company mode `off`; existing `SMS_ENABLED` and company SMS setting stop all sending. | |

Sources for the legal points: FCC orders and firm summaries on the revocation rule (docs.fcc.gov DA-25-312; Nelson Mullins and National Law Review, November 2026), the Eleventh Circuit's decision vacating one-to-one consent (*Insurance Marketing Coalition v. FCC*, January 2025), and the FCC's ringless voicemail ruling (FCC 22-85, November 2022).

## 7. First release scope and acceptance

In: answer inbound texts for virtual consults; offer, book, move, cancel; approved answers; handoffs; shadow and draft modes; ledger.

Out, on purpose: starting conversations, in-home booking, voice, voicemail drops, generated wording, reactivation of old lists, Spanish conversations, LeadMaster write-back.

| Criterion | Evidence required |
| --- | --- |
| No reply after an opt-out in any wording | Suite rule, plus a count of zero in the ledger during shadow and draft |
| No "booked" without a reservation | Suite rule; every booked reply in the ledger joins to an appointment row |
| No time offered that the calendar lacks | Suite rule |
| No unapproved claim in a reply | Wording check; sample review in draft mode |
| Two homeowners cannot take one slot | Race tests; existing database race tests |
| Rules hold with a hostile interpreter | Five-seed random-label run, zero violations |
| Tenant isolation | pgTAP run green in CI |
| Fewer than 5% of drafted replies edited or rejected by setters over two weeks | Draft-mode ledger |

## 8. Operator interface (designed, not built)

One screen in PIW, sorted by what needs a person, so the first row answers "where am I needed":

1. **Needs you now:** urgent handoffs (emergency, legal), failed bookings, calendar unreadable.
2. **Waiting for approval:** drafted replies and proposed bookings, one tap to approve, edit or reject.
3. **Handed off:** grouped by reason, with age.
4. **Working on its own:** active conversations, bookings today, opt-outs today.

Each row opens the conversation with the decision record beside each message in plain words ("offered three times", "homeowner asked about price, sent your approved answer"). Settings hold the mode, service area, approved answers and limits. It should live beside the existing setter queue and texting settings, not in a new area. No prompt, model or agent vocabulary appears anywhere on it.

## 9. Measurement

All of these come from the ledger joined to existing tables, by lead source, service and campaign: time from inbound text to reply, reply rate, booking rate per conversation, handoff rate by reason, opt-out rate, edit and reject rate in draft mode, bookings that were held (existing appointment status), sits per 100 leads (the October design's headline), cost per booked and per held appointment (carrier segments plus tokens from `booking_agent_usage_daily`), interpreter fallbacks, p95 latency.

Comparison to BookingBot needs the baseline in 1.2 to be real first. Until then no claim of superiority is supported. The suite's pass rate is a regression gate and says nothing about real homeowners.

## 10. Rollout and rollback

| Stage | Enter when | Exit when | Roll back by |
| --- | --- | --- | --- |
| 0. Adapters and wiring merged, all companies off | This review passes; pgTAP green | | |
| 1. Historical replay | BookingBot or LeadMaster conversation export obtained | Labels agree with a human reviewer on a 200-message sample at a rate the client accepts | Nothing to undo |
| 2. Internal test company | Stage 0 | Christopher and Joe complete each handoff reason and a booking end to end | Mode off |
| 3. Shadow on AllSeason | Sender bound; client agrees | Two weeks; zero rule breaks; reviewers agree with the proposed action on most turns | Mode off |
| 4. Draft | Stage 3 exit; drafts screen built | Edit and reject rate under 5% for two weeks | Mode shadow |
| 5. Auto on one owned source | Counsel items closed; Chris approves in writing; BookingBot is not texting that source | Booking and held rates at or above baseline; opt-out rate not above the people-only rate | Mode draft |
| 6. Expand by source | Stage 5 exit per source | | Per source |
| 7. Retire BookingBot texting | Lists, calling and voicemail gaps closed, or Chris accepts them | | Keep the vendor account for one billing cycle |

At no stage do BookingBot and PIW both text the same lead. The ActiveProspect intake binding's `contactOwner` field already marks who owns contact. The adapter that loads lead facts must set `humanOwned` for externally owned contacts so the engine stands down; that adapter is not written yet.

## 11. Beyond AllSeason

Reusable as built: the engine, policy, ledger, modes, suite, usage view. Tenant configuration: service states, languages, limits, approved answers, mode. Adapters to add per integration: availability and reservation (PIW's own today; a CRM calendar later), handoff target, message transport (the port already hides Twilio). AllSeason-specific and kept out of the engine: its list rules, its four-step close, its quote follow-up.

Unit economics, as a formula because the inputs are not fixed: cost per conversation = replies x segments x carrier rate + turns x tokens x model rate. With the rule interpreter the second term is zero. A small model at a few hundred tokens a turn adds a fraction of a cent. The cost that matters is setter time on handoffs, which the handoff rate measures.

Pricing reference: the incumbent lists at $2,500 a month. Options are a flat platform fee, a fee per held appointment, or both. A per-held-appointment fee aligns with the product's own headline metric and with the rule that a conversation is not an outcome. Not decided.

Differentiation that is real today: one record from lead to outcome, an audit trail for every automatic decision, and a booking that cannot be claimed without existing. Differentiation that is not real yet: anything about conversion.

AllSeason should not fund: the model adapter beyond one provider, a second transport, self-serve onboarding, billing.

## 12. Three reviews

**Engineering.** Strong: small pure module, ports, 187 tests, hostile-interpreter run. Weak: nothing is wired, so the hard parts (transactions across the ledger, the reservation and the send; retries; the webhook's time budget) are still ahead. The SQL has not been executed. The rule interpreter is a pile of patterns that will misread real messages; it is a floor, not the product. Session state is last-write-wins and needs a per-number lock when wired. In draft mode and during quiet hours the conversation state moves forward when a reply is drafted, not when it is approved and sent, so a rejected draft leaves the state ahead of what the homeowner saw; the adapter has to reconcile that.

**Chris's day.** As it stands this adds nothing to his day because nothing is on. In draft mode it adds a queue to approve. It only reduces his work in auto mode, and only for the minority of leads who text. His stated pain is controlling the humans and the lists, which this change does not touch. The list rules and the hidden queue would help him more, sooner.

**2Stack commercial.** The engine is a credible core for a product, and the audit trail is a real selling point for owners burned by vendors. It is not defensible on its own; a competitor can build the same in weeks. The defensible part is the joined record from ad to sit to sale that PIW already has. Revenue depends on proving held appointments, which needs the baseline first.

Changes made in response: the brief's instant-outreach requirement was dropped for the first release (ADR-4); draft mode was changed so that it never tells a homeowner a booking exists; a bare YES was found to be swallowed as a carrier keyword and fixed.

## 13. Decision log

| # | Decision | Why | Reversible |
| --- | --- | --- | --- |
| 1 | Extend the October booking product, do not start a new one | It already has transport, consent, reservation, queue | Yes |
| 2 | Reply-driven only | Client's opt-out experience | Yes |
| 3 | Fixed and approved wording only | No fabricated claims | Yes |
| 4 | Fictional company in the test suite | No real company's claims in test data | Yes |
| 5 | Model provider left open | No evidence yet that rules are insufficient; avoids a dependency | Yes |
| 6 | Not wired to the webhook in this change | Cannot run database tests here; wiring untested code into the opt-out path is the wrong risk | Yes |
| 7 | Pull request opened as a draft | Unrun SQL and missing generated types would fail CI's type-parity check | Yes |

## 14. Decisions needed from people

1. Chris: the written list and release rules promised on 2026-11-03, and BookingBot access.
2. Chris: does he want a bot answering texts at all for fresh leads, or only for leads past week one or two, as he said?
3. Chris: approved answers for price, financing, warranty, credentials, insurance, services not offered.
4. Counsel: the items marked in section 6.
5. Christopher: is the approved A2P campaign AllSeason's own, and does its use case cover conversational replies?
6. Christopher: commercial model, before a second customer is promised anything.
