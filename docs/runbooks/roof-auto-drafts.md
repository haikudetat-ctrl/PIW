# Roof auto drafts for ActiveProspect leads

Every ActiveProspect lead that reaches PIW through LeadConduit (`leadconduit_events`, `checkpoint_intake`) gets a roof drawn automatically and saved on `/roof-measure` as an **unreviewed auto draft**. Staff open "Auto drafts to review", check the drawing against the aerial, fix it and save; saving marks it reviewed. The PDF report of an unreviewed draft carries a "not reviewed" banner on every page.

## How it works

1. `roof-auto-draft-sweeper` (Inngest, every 5 minutes) queues intakes received since `ROOF_AUTO_DRAFTS_START_AT` into `roof_auto_drafts`: non-test, with an address, one per LeadConduit lead id.
2. It claims up to 10 at a time (no more than `ROOF_AUTO_DRAFTS_DAILY_LIMIT` new ones per 24 hours) and for each:
   - skips addresses outside `ROOF_AUTO_DRAFTS_STATES` (default NJ), before any paid call when the address names its state;
   - geocodes with Google Places Text Search (the measuring page's key, `ROOF_MEASURE_GOOGLE_API_KEY`);
   - calls Google Solar Building Insights (HIGH, then MEDIUM once), counted against the shared 9,500/month cap (`reserve_provider_usage`);
   - turns Solar's segments into planes exactly as the measuring page does, works out edges and totals, and saves a `roof_measurements` row with `origin = 'auto'`, `engine = 'solar'` and `review_flags` (far-off building, medium imagery, drawn vs blended squares disagreeing, edges to check, old imagery).
3. Network or provider errors retry after 15 and 30 minutes, then the draft is marked `failed`.

Statuses in `roof_auto_drafts`: `queued`, `drafted`, `not_found`, `out_of_area`, `no_coverage`, `over_budget`, `failed`, `purged`.

## Lead review and acceptance

Auto-drafted ActiveProspect leads are not Rake leads until someone accepts them. The home dashboard's **Lead review** tab lists every drawn lead nobody has accepted, with its roof, and an **Accept** button (managers and above). Accepting (`accept_roof_auto_draft_lead`) creates a normal Rake lead from the LeadConduit intake (`source_system = 'leadconduit'`, stage `new`, so it shows in Respond now), or links the existing Rake lead with the same phone. It sends no text, Meta event or JobNimbus record. A lead whose intake contact details were already redacted can't be accepted.

## Retention

`leadconduit-contact-retention` (daily) now also runs `purge_roof_auto_drafts`: once a lead's LeadConduit address is redacted (30 days after delivery, 90 days otherwise), its unreviewed auto draft is deleted unless the lead was accepted. Reviewed drafts and accepted leads stay. Google's Solar response is cleared from auto drafts after 30 days; the drawing itself stays.

## Switching it on

1. Apply `supabase/migrations/20261202170000_roof_auto_drafts.sql` to production.
2. In Vercel (project `piw`, Production): `ROOF_AUTO_DRAFTS_ENABLED=true`, `ROOF_AUTO_DRAFTS_START_AT=<ISO time>` (only leads from then on are drawn), optionally `ROOF_AUTO_DRAFTS_DAILY_LIMIT` (default 80) and `ROOF_AUTO_DRAFTS_STATES` (default `NJ`). `ROOF_MEASURE_GOOGLE_API_KEY` and `ACCESS_ROUTE_COMPANY_ID` must already be set.
3. Redeploy (the schedule is only served while the flag is on).

Backfilling older leads means setting `ROOF_AUTO_DRAFTS_START_AT` earlier; every queued lead costs a geocode and one or two Solar calls.

## Cost (Dec 2026 volume: about 1,200 ActiveProspect intakes a month)

- Solar Building Insights: 1 call per lead, 2 when HIGH has no coverage. Shared cap 9,500/month with the roof estimate worker (18 calls in Nov 2026). At the Nov 2026 list price noted in `lookup.ts` (10,000 free a month, then $10 per 1,000), this volume costs nothing.
- Places Text Search with location: 1 call per in-state lead. Check its current price and free allowance on the Google Maps Platform price sheet; at list price it is a few cents per call beyond the allowance.

## Google terms

The Solar API's terms list energy (solar) uses; roof measurement for roofing quotes isn't among them, and cached Solar content is limited to 30 days. This engine is the same one the staff measuring page already uses, but running it for every purchased lead widens that use. The open-data LiDAR engine (USGS 3DEP + building outlines; Nov 2026 prototype, 7.5% median squares error vs Roofr) is meant to replace or back it up behind the same `draftRoofFromAddress` shape.
