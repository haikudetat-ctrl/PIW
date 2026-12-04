-- LeadMaster rep notes and lead source in the change log.
--
-- The "Sync to Rake" presets read LeadMaster's "Sales Rep Comments/Notes"
-- and "Lead Source" columns (from AllSeason's saved views). Rep notes are the
-- closest thing to contact outcomes LeadMaster shows on a search screen, so a
-- change to them is logged like a stage or rep change.

alter table public.leadmaster_records
  add column rep_notes text;

comment on column public.leadmaster_records.rep_notes is
  'LeadMaster "Sales Rep Comments/Notes" as last seen on the search screen. Raw value.';

alter table public.leadmaster_record_events
  drop constraint leadmaster_record_events_field_check;
alter table public.leadmaster_record_events
  add constraint leadmaster_record_events_field_check check (field in (
    'record', 'stage', 'sales_rep', 'disposition', 'campaign',
    'opportunity_status', 'opportunity_stage', 'call_attempts',
    'lead_source', 'rep_notes'
  ));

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
  new.rep_notes := coalesce(new.rep_notes, old.rep_notes);
  return new;
end;
$$;

revoke all on function public.keep_known_leadmaster_values() from public, anon, authenticated;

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
    array['call_attempts', old.call_attempts::text, new.call_attempts::text],
    array['lead_source', old.lead_source, new.lead_source],
    array['rep_notes', old.rep_notes, new.rep_notes]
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
