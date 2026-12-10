# All Season lead sheet

One Google Sheet ("AllSeason Leads (Meta + websites)") lists every All Season
lead from three places: Meta instant forms, the allseasonsolar.net quote form,
and the roofing quote site (allseasonroofingquote.com and its estimate host).

## How rows get there

| Source | Where the lead lives today | How it reaches the sheet |
| --- | --- | --- |
| allseasonsolar.net | PIW `leads`, `source_system = all-season-website` | Lead export below |
| Roofing quote site | PIW `leads`, `source_system = canonical-roof-assessment` | Lead export below |
| Meta instant form | Zapier alert email "[2Stack Meta Lead] ..." only, until AllSeason grants PIW Leads Access | The sheet's script reads those alerts in Gmail (last 3 days); once PIW imports Meta leads (`meta-instant-form`), the export carries them with the own/rent answer and the PIW row replaces the email row (same `meta:<lead id>` key) |

A Google Apps Script bound to the sheet
(`infrastructure/google-apps-script/all-season-lead-sheet.gs`) runs every 15
minutes. It pulls the whole lead list (a few hundred rows), upserts by the
Lead key column, refreshes Status, never touches Team notes, and re-sorts newest
first. Internal test submissions (2Stack addresses, test.com, 555 numbers) and
`is_test` leads are left out.

## Lead export endpoint

`GET /api/integrations/all-season/lead-export` with
`Authorization: Bearer <ALL_SEASON_LEAD_EXPORT_TOKEN>`.

- Off (503) until `ALL_SEASON_LEAD_EXPORT_TOKEN` (32+ bytes) and
  `ALL_SEASON_INTAKE_COMPANY_ID` are set in Vercel.
- Read-only. Returns non-test leads for that company, oldest first, capped at
  2,000 (`truncated: true` past that). Optional `since` narrows by `created_at`.
- The token gives read access to lead contact details: keep it in Vercel and the
  sheet's Script properties only. Rotate by setting a new value in both.

## Setup

1. Merge, set `ALL_SEASON_LEAD_EXPORT_TOKEN` on the `piw` Production
   environment (for example `openssl rand -base64 48`), redeploy.
2. Open the sheet: Extensions > Apps Script, paste the script, save.
3. Project Settings > Script properties: `PIW_BASE_URL` =
   `https://rake.2-stack.com`, `PIW_EXPORT_TOKEN` = the same token.
4. Run `setup()` once and approve. It installs the 15-minute trigger and syncs.

The script runs as whoever ran `setup()`. That Google account must receive the
Meta alert emails (today chris@2stacksystems.com is bcc'd on them).

## Failure modes

- PIW down or token wrong: the run still adds Meta alert rows, then fails and
  Apps Script emails the script owner. The next good run catches up.
- Zapier alert format changes: Meta rows stop appearing from email; the run
  does not fail. Check the newest alert if Meta rows dry up.
- Someone renames a header in the Leads tab: the sync stops on purpose and
  emails the owner rather than writing into the wrong column.
- Status is PIW's stage. Notes typed into synced columns get overwritten; use
  the last three columns (Team notes, Team status, Team status date), which the
  sync never writes and the sort keeps with their row.
- A placeholder ("In Meta only (not in alert)", "Not tracked yet", "Not
  answered" or blank) never replaces a real value, so own/rent answers imported
  from a Meta Leads Center export stay put.
