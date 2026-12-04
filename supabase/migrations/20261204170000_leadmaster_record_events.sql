-- A change log for LeadMaster records, so Rake can show what happened to a
-- lead in AllSeason's CRM over time (rep changes, stage moves, dispositions,
-- call attempts) instead of only its latest state.
--
-- Every write to leadmaster_records (CSV upload, Sync to Rake, the scheduled
-- API read) goes through the trigger below, so the log builds itself from
-- whichever source is running. It starts from the day this ships; history
-- from before that comes only from LeadMaster's API once it is granted.

alter table public.leadmaster_records
  add column call_attempts integer check (call_attempts is null or call_attempts >= 0);

comment on column public.leadmaster_records.call_attempts is
  'LeadMaster "Number Of Call Attempts" as last seen. Raw value.';

create table public.leadmaster_record_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  record_kind text not null,
  record_id text not null,
  phone_normalized text,
  event text not null check (event in ('first_seen', 'changed')),
  field text not null check (field in (
    'record', 'stage', 'sales_rep', 'disposition', 'campaign',
    'opportunity_status', 'opportunity_stage', 'call_attempts'
  )),
  old_value text,
  new_value text,
  source text not null,
  observed_at timestamptz not null default now()
);

comment on table public.leadmaster_record_events is
  'What changed on each LeadMaster record and when Rake first saw the change. Written only by the leadmaster_records trigger.';

create index leadmaster_record_events_phone_idx
  on public.leadmaster_record_events(company_id, phone_normalized, observed_at desc)
  where phone_normalized is not null;
create index leadmaster_record_events_record_idx
  on public.leadmaster_record_events(company_id, record_kind, record_id, observed_at desc);

alter table public.leadmaster_record_events enable row level security;
revoke all on public.leadmaster_record_events from anon, authenticated;
grant select on public.leadmaster_record_events to authenticated;
grant all on public.leadmaster_record_events to service_role;
create policy "company members read LeadMaster record events" on public.leadmaster_record_events
  for select to authenticated using (company_id = (select public.current_company_id()));

-- A blank in a later sync means "not in this download", not "cleared": a CSV
-- may leave out a column the API filled. LeadMaster's own "None" arrives as
-- an empty string and does clear the value.
create or replace function public.keep_known_leadmaster_values()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.recdno := coalesce(new.recdno, old.recdno);
  new.opportunity_id := coalesce(new.opportunity_id, old.opportunity_id);
  new.external_lead_id := coalesce(new.external_lead_id, old.external_lead_id);
  new.workgroup := coalesce(new.workgroup, old.workgroup);
  new.lead_source := coalesce(new.lead_source, old.lead_source);
  new.disposition := coalesce(new.disposition, old.disposition);
  new.opportunity_status := coalesce(new.opportunity_status, old.opportunity_status);
  new.opportunity_stage := coalesce(new.opportunity_stage, old.opportunity_stage);
  new.opportunity_value := coalesce(new.opportunity_value, old.opportunity_value);
  new.vendor_updated_at := coalesce(new.vendor_updated_at, old.vendor_updated_at);
  new.phone_normalized := coalesce(new.phone_normalized, old.phone_normalized);
  new.email_normalized := coalesce(new.email_normalized, old.email_normalized);
  new.stage := coalesce(new.stage, old.stage);
  new.sales_rep := coalesce(new.sales_rep, old.sales_rep);
  new.campaign := coalesce(new.campaign, old.campaign);
  new.contact_name := coalesce(new.contact_name, old.contact_name);
  new.call_attempts := coalesce(new.call_attempts, old.call_attempts);
  return new;
end;
$$;

revoke all on function public.keep_known_leadmaster_values() from public, anon, authenticated;

create trigger leadmaster_records_keep_known_values
  before update on public.leadmaster_records
  for each row execute function public.keep_known_leadmaster_values();

create or replace function public.log_leadmaster_record_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  changes text[][];
  change text[];
begin
  if tg_op = 'INSERT' then
    insert into public.leadmaster_record_events
      (company_id, record_kind, record_id, phone_normalized, event, field, new_value, source, observed_at)
    values
      (new.company_id, new.record_kind, new.record_id, new.phone_normalized, 'first_seen', 'record',
       concat_ws(' · ', nullif(new.stage, ''), nullif(new.sales_rep, '')), new.source, new.ingested_at);
    return new;
  end if;

  changes := array[
    array['stage', old.stage, new.stage],
    array['sales_rep', old.sales_rep, new.sales_rep],
    array['disposition', old.disposition, new.disposition],
    array['campaign', old.campaign, new.campaign],
    array['opportunity_status', old.opportunity_status, new.opportunity_status],
    array['opportunity_stage', old.opportunity_stage, new.opportunity_stage],
    array['call_attempts', old.call_attempts::text, new.call_attempts::text]
  ];
  foreach change slice 1 in array changes loop
    if change[2] is distinct from change[3] then
      insert into public.leadmaster_record_events
        (company_id, record_kind, record_id, phone_normalized, event, field, old_value, new_value, source, observed_at)
      values
        (new.company_id, new.record_kind, new.record_id, new.phone_normalized, 'changed', change[1],
         change[2], change[3], new.source, new.ingested_at);
    end if;
  end loop;
  return new;
end;
$$;

revoke all on function public.log_leadmaster_record_change() from public, anon, authenticated;

create trigger leadmaster_records_log_change
  after insert or update on public.leadmaster_records
  for each row execute function public.log_leadmaster_record_change();

-- Records already loaded count as first seen when they were ingested.
insert into public.leadmaster_record_events
  (company_id, record_kind, record_id, phone_normalized, event, field, new_value, source, observed_at)
select company_id, record_kind, record_id, phone_normalized, 'first_seen', 'record',
       concat_ws(' · ', nullif(stage, ''), nullif(sales_rep, '')), source, ingested_at
from public.leadmaster_records;
