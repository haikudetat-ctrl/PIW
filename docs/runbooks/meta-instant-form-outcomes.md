# Meta instant form leads and outcomes

PIW pulls AllSeason's Meta instant form leads, with every form answer, and
sends each lead's funnel stage back to Meta as Conversion Leads events. It also
keeps a value-based seed audience of JobNimbus customers current. Everything is
off until its flag is set.

## What runs

| Piece | Schedule | Flag | Writes to |
|---|---|---|---|
| Lead import | every 15 min | `META_INSTANT_FORM_IMPORT_ENABLED` | `meta_instant_form_leads`, `leads` |
| Outcome events | same run, after import | `META_CRM_EVENTS_ENABLED` | Meta dataset `META_CRM_DATASET_ID` |
| Seed audience | Mondays 5 AM ET | `META_SEED_AUDIENCE_SYNC_ENABLED` | Meta audience `META_SEED_AUDIENCE_ID` |

The import backfills 90 days on its first run (all Meta keeps), then reads
from an hour before the newest stored lead. A lead with a name, phone and
email also gets a PIW `leads` row (`source_system = meta-instant-form`). No
pipeline run is created, so no lead distribution, texting or estimate fires.

## Stages sent to Meta

| Stage | From |
|---|---|
| Homeowner / Renter Disqualified | the form's own or rent answer |
| Appointment Set | PIW stage `appointment_set` or later, or a JobNimbus appointment |
| Quoted | PIW `proposal_sent`/`won`, or JobNimbus Quoted or later |
| Sold (with value) | PIW `won`, or JobNimbus Signed Contract or later |
| Job Completed (with value) | JobNimbus Job Completed / Pending Payments |

Higher stages imply lower ones. A JobNimbus job matches a Meta lead when its
primary contact has the lead's email or phone and was created after the lead.
Each lead and stage is sent once (`meta_crm_event_deliveries`), five tries at
most. Only leads from the last 90 days are considered.

## Seed audience

Contacts with a JobNimbus job created in the last 36 months that reached
Quoted or later. Value is the best signed job's approved total; a quote with
no sale counts as $500. Hashed email, phone, first and last name, ZIP, state
and country; the value is sent plain, as Meta requires for value-based
audiences. Each run replaces the audience's members (`usersreplace`).

## Env vars

- `META_SYSTEM_USER_ACCESS_TOKEN`: system-user token from AllSeason's Business
  Manager. Needs `leads_retrieval`, `pages_show_list`, `pages_read_engagement`,
  `ads_management`, and assets assigned: the Page (with Leads Access for the
  system user), the dataset, the ad account.
- `META_GRAPH_API_VERSION`: already set for the website CAPI.
- `META_INSTANT_FORM_COMPANY_ID`: All Season Solar's company ID.
- `META_INSTANT_FORM_IDS`: comma-separated form IDs.
- `META_CRM_DATASET_ID`: the dataset Conversion Leads is set up on.
- `META_SEED_AUDIENCE_ID`: a value-based customer list audience made in Ads
  Manager.

## Checks

```sql
-- Imported leads and their answers
select meta_created_at, campaign_name, ownership, lead_id is not null as in_piw
from meta_instant_form_leads order by meta_created_at desc limit 20;

-- Outcome delivery health
select stage, status, count(*) from meta_crm_event_deliveries group by 1, 2 order by 1, 2;
```

Turning a flag off stops the work on the next deploy; rows already queued stay
pending and are sent when the flag returns.
