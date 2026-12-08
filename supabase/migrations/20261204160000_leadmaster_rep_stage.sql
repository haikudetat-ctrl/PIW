-- LeadMaster rep, stage and campaign, so Rake can show when a lead is already
-- being worked in AllSeason's LeadMaster CRM.
--
-- Rows arrive two ways:
--   * 'api'        the scheduled read of LeadMaster's web API (needs an API
--                  access token from LeadMaster; see the runbook)
--   * 'csv_export' a LeadMaster search-results download uploaded by a manager
--                  on /access-route/leadmaster
--
-- stage holds LeadMaster's own stage label in upper case (LEAD, OPPORTUNITY,
-- WON, LOST). Nothing here writes back to LeadMaster.

alter table public.leadmaster_records
  add column sales_rep text,
  add column campaign text,
  add column stage text,
  add column contact_name text,
  add column source text not null default 'api'
    check (source in ('api', 'csv_export'));

comment on column public.leadmaster_records.stage is
  'LeadMaster stage label, upper case (LEAD, OPPORTUNITY, WON, LOST). Raw value, not mapped.';
comment on column public.leadmaster_records.source is
  'How the row arrived: api (scheduled read) or csv_export (uploaded search results).';
