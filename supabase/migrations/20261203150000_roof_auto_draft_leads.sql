-- ActiveProspect leads with a roof auto draft are shown for review on the
-- dashboard before they become Rake leads. Until someone accepts one it stays
-- out of `leads`, so nothing that works from leads (Respond now, texting,
-- Meta, setter queues, speed to lead) sees it. Accepting creates a normal
-- lead from the LeadConduit intake, or links the lead that already has that
-- phone number, and records who accepted it.

alter table public.roof_auto_drafts
  add column lead_id uuid,
  add column accepted_at timestamptz,
  add column accepted_by uuid references public.admin_profiles(id) on delete set null,
  add constraint roof_auto_drafts_lead_fkey
    foreign key (company_id, lead_id) references public.leads(company_id, id) on delete set null (lead_id);

create index roof_auto_drafts_to_accept_idx
  on public.roof_auto_drafts(company_id, created_at desc)
  where status = 'drafted' and accepted_at is null;

-- Accept one auto-drafted ActiveProspect lead as a Rake lead. Managers and
-- above in the draft's company only. Returns the lead's id; accepting twice
-- returns the same lead.
create function public.accept_roof_auto_draft_lead(p_draft_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_draft public.roof_auto_drafts%rowtype;
  v_event public.leadconduit_events%rowtype;
  v_lead_id uuid;
  v_matches integer;
begin
  if not public.has_company_role('manager') then
    raise exception 'Only managers can accept leads' using errcode = '42501';
  end if;

  select * into v_draft
  from public.roof_auto_drafts
  where id = p_draft_id and company_id = public.current_company_id()
  for update;
  if not found then
    raise exception 'Roof draft not found' using errcode = 'P0002';
  end if;
  if v_draft.lead_id is not null then
    return v_draft.lead_id;
  end if;
  if v_draft.status <> 'drafted' then
    raise exception 'Only a drawn lead can be accepted' using errcode = '22023';
  end if;

  select * into v_event
  from public.leadconduit_events
  where id = v_draft.leadconduit_event_id;
  if not found
    or pg_catalog.length(pg_catalog.btrim(coalesce(v_event.lead_name, ''))) = 0
    or pg_catalog.length(pg_catalog.btrim(coalesce(v_event.submitted_phone, ''))) = 0
    or pg_catalog.length(pg_catalog.btrim(coalesce(v_event.submitted_email, ''))) = 0
    or pg_catalog.length(pg_catalog.btrim(coalesce(v_event.submitted_address, ''))) = 0
  then
    raise exception 'This lead no longer has the contact details a Rake lead needs' using errcode = '22023';
  end if;

  -- Someone already in Rake with this phone: link them rather than duplicate.
  if v_event.phone_normalized is not null then
    select count(*), (pg_catalog.array_agg(lead.id order by lead.created_at))[1]
    into v_matches, v_lead_id
    from public.leads as lead
    where lead.company_id = v_draft.company_id
      and lead.is_test = false
      and lead.phone_e164 = v_event.phone_normalized;
    if v_matches > 1 then
      v_lead_id := null;
      raise exception 'More than one Rake lead has this phone number' using errcode = '23505';
    end if;
  end if;

  if v_lead_id is null then
    insert into public.leads (
      company_id, name, phone, email, submitted_address, service_requested,
      source_system, external_lead_id, source_record_id, original_lead_source, campaign,
      consent_reference, trustedform_url, source_submitted_at, phone_e164, email_normalized,
      notes
    ) values (
      v_draft.company_id,
      pg_catalog.btrim(v_event.lead_name),
      pg_catalog.btrim(v_event.submitted_phone),
      pg_catalog.btrim(v_event.submitted_email),
      pg_catalog.btrim(v_event.submitted_address),
      'roofing',
      'leadconduit',
      v_draft.source_lead_id,
      v_draft.source_lead_id,
      coalesce(nullif(pg_catalog.btrim(coalesce(v_event.source_name, '')), ''), 'ActiveProspect'),
      v_event.campaign,
      v_event.consent_reference,
      v_event.trustedform_url,
      v_event.occurred_at,
      v_event.phone_normalized,
      v_event.email_normalized,
      'ActiveProspect lead accepted from roof review'
    )
    on conflict (company_id, source_system, external_lead_id)
      where external_lead_id is not null
      do update set updated_at = pg_catalog.now()
    returning id into v_lead_id;
  end if;

  update public.roof_auto_drafts
  set lead_id = v_lead_id, accepted_at = pg_catalog.now(), accepted_by = auth.uid()
  where id = v_draft.id;

  return v_lead_id;
end;
$$;

revoke all on function public.accept_roof_auto_draft_lead(uuid) from public, anon;
grant execute on function public.accept_roof_auto_draft_lead(uuid) to authenticated;

-- Retention: an accepted lead keeps its roof draft even after the intake's
-- contact details are redacted; it is now the company's lead.
create or replace function public.purge_roof_auto_drafts(p_company_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_purged integer;
begin
  with gone as (
    select d.id as draft_id, d.roof_measurement_id
    from public.roof_auto_drafts as d
    left join public.leadconduit_events as e on e.id = d.leadconduit_event_id
    where d.company_id = p_company_id
      and d.status <> 'purged'
      and d.lead_id is null
      and (e.id is null or e.submitted_address is null)
  ),
  deleted as (
    delete from public.roof_measurements as m
    using gone as g
    where m.id = g.roof_measurement_id and m.origin = 'auto' and m.reviewed_at is null
    returning m.id
  )
  update public.roof_auto_drafts as d
  set status = 'purged', roof_measurement_id = null, claimed_at = null
  from gone as g
  where d.id = g.draft_id
    and (g.roof_measurement_id is null or g.roof_measurement_id in (select id from deleted));
  get diagnostics v_purged = row_count;

  update public.roof_measurements
  set solar_response = null
  where company_id = p_company_id and origin = 'auto'
    and solar_response is not null and created_at < now() - interval '30 days';

  return v_purged;
end;
$$;

revoke all on function public.purge_roof_auto_drafts(uuid) from public, anon, authenticated;
