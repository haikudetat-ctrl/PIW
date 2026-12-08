-- Every new lead emails AllSeason's Roofing Leads inbox, whatever brought it
-- in. Until now only Meta campaign leads queued an internal email; website
-- leads went to LeadConduit alone, so a LeadConduit rejection (for example a
-- failed TrustedForm claim) meant nobody at AllSeason heard about the lead.
--
-- The email is queued in the same delivery ledger as the other destinations,
-- so it keeps the ledger's claim, retry and five-minute recovery sweep. Test
-- leads are skipped, and so are leads submitted more than two days before
-- they reach PIW: the Meta instant form import backfills 90 days on its first
-- run, and old leads should not flood the inbox. Leads that already exist are
-- not backfilled.

-- Meta instant form leads and accepted roof auto drafts have no pipeline run,
-- so the internal email row cannot require one.
alter table public.lead_distribution_deliveries
  alter column pipeline_run_id drop not null,
  drop constraint lead_distribution_deliveries_destination_source_check,
  add constraint lead_distribution_deliveries_destination_source_check check (
    (destination = 'activeprospect_web' and source_label in ('Web Solar', 'Web Roofing'))
    or (
      destination in ('activeprospect_existing', 'activeprospect_secondary')
      and source_label in ('Meta70', 'Meta30')
    )
    or (
      destination = 'internal_email'
      and source_label in (
        'Meta70', 'Meta30', 'Web Solar', 'Web Roofing',
        'Roof Estimate', 'Meta Form', 'Lead'
      )
    )
  );

create function public.queue_internal_lead_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source_label text;
begin
  if new.is_test
    or coalesce(new.source_submitted_at, new.created_at) < pg_catalog.now() - interval '2 days'
  then
    return new;
  end if;

  -- Meta campaign labels match queue_meta_lead_distribution, so the Meta
  -- trigger finds this row instead of adding a second one.
  v_source_label := case
    when pg_catalog.lower(pg_catalog.btrim(coalesce(new.utm_source, ''))) in ('meta', 'facebook', 'instagram')
      and pg_catalog.btrim(coalesce(new.utm_campaign, '')) in ('AS | Campaign 1', 'Meta70') then 'Meta70'
    when pg_catalog.lower(pg_catalog.btrim(coalesce(new.utm_source, ''))) in ('meta', 'facebook', 'instagram')
      and pg_catalog.btrim(coalesce(new.utm_campaign, '')) in ('AS | Campaign 2', 'Meta30') then 'Meta30'
    when new.source_system = 'all-season-website' and new.service_requested = 'roofing' then 'Web Roofing'
    when new.source_system = 'all-season-website' then 'Web Solar'
    when new.source_system = 'canonical-roof-assessment' then 'Roof Estimate'
    when new.source_system = 'meta-instant-form' then 'Meta Form'
    else 'Lead'
  end;

  insert into public.lead_distribution_deliveries (
    company_id, lead_id, destination, source_label
  ) values (
    new.company_id, new.id, 'internal_email', v_source_label
  )
  on conflict on constraint lead_distribution_deliveries_lead_id_destination_key do nothing;

  return new;
end;
$$;

revoke all on function public.queue_internal_lead_email() from public, anon, authenticated, service_role;

create trigger leads_queue_internal_email
after insert on public.leads
for each row
execute function public.queue_internal_lead_email();
