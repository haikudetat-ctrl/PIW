-- Meta instant form leads and their outcomes, sent back to Meta.
--
-- 1. meta_instant_form_leads keeps every lead pulled from Meta's Graph API
--    with all of its form answers (field_data) and the Meta lead ID. A PIW
--    leads row is made for it when the form gave a name, phone and email.
--    No pipeline run is created, so nothing downstream (lead distribution,
--    texting, estimates) fires for these rows.
-- 2. meta_crm_event_deliveries is the ledger of funnel stages sent to Meta as
--    Conversion Leads (CRM) events, one row per lead and stage. Stages come
--    from the form's own/rent answer, the PIW lead stage and the matching
--    JobNimbus job. Higher stages imply the lower ones, so a sold lead is
--    also a quoted homeowner when Meta optimizes on Quoted.
--
-- Nothing here talks to Meta. The import and the sender are Inngest
-- functions that only run when their env flags are on.

create table public.meta_instant_form_leads (
  id uuid primary key default extensions.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  meta_lead_id text not null check (meta_lead_id ~ '^[0-9]{6,20}$'),
  form_id text not null check (form_id ~ '^[0-9]{1,20}$'),
  page_id text,
  ad_id text,
  ad_name text,
  adset_id text,
  adset_name text,
  campaign_id text,
  campaign_name text,
  platform text,
  is_organic boolean,
  meta_created_at timestamptz not null,
  field_data jsonb not null check (pg_catalog.jsonb_typeof(field_data) = 'array'),
  ownership text not null default 'unknown'
    check (ownership in ('owner', 'renter', 'unknown')),
  email_normalized text,
  phone_e164 text,
  zip text,
  state_code text,
  lead_id uuid,
  imported_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  unique (company_id, meta_lead_id),
  foreign key (company_id, lead_id)
    references public.leads(company_id, id) on delete set null (lead_id)
);

create index meta_instant_form_leads_recent_idx
  on public.meta_instant_form_leads(company_id, meta_created_at desc);
create index meta_instant_form_leads_email_idx
  on public.meta_instant_form_leads(company_id, email_normalized)
  where email_normalized is not null;
create index meta_instant_form_leads_phone_idx
  on public.meta_instant_form_leads(company_id, phone_e164)
  where phone_e164 is not null;

alter table public.meta_instant_form_leads enable row level security;
revoke all on table public.meta_instant_form_leads
  from public, anon, authenticated, service_role;
grant select on table public.meta_instant_form_leads to service_role;

create table public.meta_crm_event_deliveries (
  id uuid primary key default extensions.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  form_lead_id uuid not null references public.meta_instant_form_leads(id) on delete cascade,
  stage text not null check (stage in (
    'Homeowner', 'Renter Disqualified', 'Appointment Set', 'Quoted', 'Sold', 'Job Completed'
  )),
  stage_source text not null check (stage_source in ('form', 'piw', 'jobnimbus')),
  event_time timestamptz not null,
  value numeric(12, 2) check (value is null or value >= 0),
  status text not null default 'pending' check (
    status in ('pending', 'sending', 'sent', 'retryable_failed', 'permanent_failed')
  ),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  meta_http_status integer check (meta_http_status is null or meta_http_status between 100 and 599),
  meta_trace_id text check (meta_trace_id is null or pg_catalog.length(meta_trace_id) <= 128),
  last_error_category text check (
    last_error_category is null or pg_catalog.length(last_error_category) <= 128
  ),
  last_attempted_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  unique (form_lead_id, stage)
);

create index meta_crm_event_pending_idx
  on public.meta_crm_event_deliveries(status, updated_at)
  where status in ('pending', 'retryable_failed', 'sending');

alter table public.meta_crm_event_deliveries enable row level security;
revoke all on table public.meta_crm_event_deliveries
  from public, anon, authenticated, service_role;
grant select on table public.meta_crm_event_deliveries to service_role;

-- -----------------------------------------------------------------------------
-- Import one lead. Idempotent on (company_id, meta_lead_id): a re-poll updates
-- the stored answers and never makes a second PIW lead.
-- -----------------------------------------------------------------------------
create function public.import_meta_instant_form_lead(
  p_company_id uuid,
  p_meta_lead_id text,
  p_form_id text,
  p_page_id text,
  p_ad_id text,
  p_ad_name text,
  p_adset_id text,
  p_adset_name text,
  p_campaign_id text,
  p_campaign_name text,
  p_platform text,
  p_is_organic boolean,
  p_meta_created_at timestamptz,
  p_field_data jsonb,
  p_ownership text,
  p_name text,
  p_phone text,
  p_phone_e164 text,
  p_email text,
  p_email_normalized text,
  p_submitted_address text,
  p_zip text,
  p_state_code text
) returns table (form_lead_id uuid, lead_id uuid, is_new boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.meta_instant_form_leads%rowtype;
  v_is_new boolean := false;
  v_lead_id uuid;
begin
  if p_ownership not in ('owner', 'renter', 'unknown') then
    raise exception 'Invalid ownership';
  end if;

  insert into public.meta_instant_form_leads (
    company_id, meta_lead_id, form_id, page_id, ad_id, ad_name, adset_id, adset_name,
    campaign_id, campaign_name, platform, is_organic, meta_created_at, field_data,
    ownership, email_normalized, phone_e164, zip, state_code
  ) values (
    p_company_id, p_meta_lead_id, p_form_id, p_page_id, p_ad_id, p_ad_name, p_adset_id,
    p_adset_name, p_campaign_id, p_campaign_name, p_platform, p_is_organic,
    p_meta_created_at, p_field_data, p_ownership, p_email_normalized, p_phone_e164,
    p_zip, p_state_code
  )
  on conflict (company_id, meta_lead_id) do nothing
  returning * into v_row;

  if found then
    v_is_new := true;
  else
    update public.meta_instant_form_leads as form_lead
    set field_data = p_field_data,
        ownership = p_ownership,
        email_normalized = p_email_normalized,
        phone_e164 = p_phone_e164,
        zip = p_zip,
        state_code = p_state_code,
        updated_at = pg_catalog.now()
    where form_lead.company_id = p_company_id
      and form_lead.meta_lead_id = p_meta_lead_id
    returning * into strict v_row;
  end if;

  v_lead_id := v_row.lead_id;
  if v_lead_id is null
    and pg_catalog.length(pg_catalog.btrim(coalesce(p_name, ''))) > 0
    and pg_catalog.length(pg_catalog.btrim(coalesce(p_phone, ''))) > 0
    and pg_catalog.length(pg_catalog.btrim(coalesce(p_email, ''))) > 0
  then
    insert into public.leads (
      company_id, name, phone, email, submitted_address, service_requested,
      source_system, external_lead_id, meta_lead_id, original_lead_source, campaign,
      source_submitted_at, phone_e164, email_normalized, notes
    ) values (
      p_company_id, pg_catalog.btrim(p_name), pg_catalog.btrim(p_phone),
      pg_catalog.btrim(p_email),
      coalesce(nullif(pg_catalog.btrim(coalesce(p_submitted_address, '')), ''),
               'Not provided on Meta form'),
      'roofing', 'meta-instant-form', p_meta_lead_id, p_meta_lead_id,
      'Meta Instant Form', p_campaign_name, p_meta_created_at, p_phone_e164,
      p_email_normalized,
      case p_ownership
        when 'renter' then 'Meta form: rents the home'
        when 'owner' then 'Meta form: owns the home'
        else null
      end
    )
    on conflict (company_id, source_system, external_lead_id)
      where external_lead_id is not null
      do update set updated_at = pg_catalog.now()
    returning id into v_lead_id;

    update public.meta_instant_form_leads
    set lead_id = v_lead_id
    where id = v_row.id;
  end if;

  return query select v_row.id, v_lead_id, v_is_new;
end;
$$;

-- -----------------------------------------------------------------------------
-- Queue every stage a Meta lead has reached that has not been queued yet.
-- Safe to run on every sync: one ledger row per lead and stage.
-- Only leads from the last 90 days are considered, the window Meta accepts
-- lead updates for.
-- -----------------------------------------------------------------------------
create function public.queue_meta_crm_outcomes(
  p_company_id uuid,
  p_observed_at timestamptz
) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inserted integer;
begin
  with recent as (
    select form_lead.*
    from public.meta_instant_form_leads as form_lead
    where form_lead.company_id = p_company_id
      and form_lead.meta_created_at > p_observed_at - interval '90 days'
  ),
  piw as (
    select recent.id as form_lead_id, lead.stage::text as piw_stage, lead.updated_at
    from recent
    join public.leads as lead
      on lead.company_id = recent.company_id and lead.id = recent.lead_id
  ),
  jn as (
    -- A JobNimbus job counts for a Meta lead when its primary contact shares
    -- the lead's email or phone and was created after the Meta lead (one day
    -- of slack for clock and data-entry differences).
    select recent.id as form_lead_id, stage.stage as jn_stage,
           coalesce(job.status_changed_at, job.jn_updated_at, p_observed_at) as changed_at,
           coalesce(job.approved_total, job.estimate_total) as job_value
    from recent
    join public.jn_contacts as contact
      on contact.company_id = recent.company_id
     and contact.jn_created_at >= recent.meta_created_at - interval '1 day'
     and (
       (recent.email_normalized is not null and contact.email_normalized = recent.email_normalized)
       or (recent.phone_e164 is not null and contact.phone_normalized = recent.phone_e164)
     )
    join public.jn_jobs as job
      on job.company_id = contact.company_id and job.primary_contact_jnid = contact.jnid
    join public.jobnimbus_status_stages as stage
      on stage.status_name = job.status_name
     and (stage.company_id is null or stage.company_id = recent.company_id)
  ),
  reached as (
    select recent.id as form_lead_id,
           case recent.ownership when 'owner' then 'Homeowner' else 'Renter Disqualified' end as stage,
           'form' as stage_source,
           recent.meta_created_at as event_time,
           null::numeric as value
    from recent
    where recent.ownership in ('owner', 'renter')

    union all
    select piw.form_lead_id, implied.stage, 'piw', piw.updated_at, null::numeric
    from piw
    cross join lateral (
      values
        ('Appointment Set', piw.piw_stage in ('appointment_set', 'estimating', 'proposal_sent', 'won')),
        ('Quoted', piw.piw_stage in ('proposal_sent', 'won')),
        ('Sold', piw.piw_stage = 'won')
    ) as implied(stage, applies)
    where implied.applies

    union all
    select jn.form_lead_id, implied.stage, 'jobnimbus', jn.changed_at,
           case when implied.stage in ('Sold', 'Job Completed') then jn.job_value end
    from jn
    cross join lateral (
      values
        ('Appointment Set', jn.jn_stage in ('appointment_set', 'quoted', 'sold', 'in_production', 'completed')),
        ('Quoted', jn.jn_stage in ('quoted', 'sold', 'in_production', 'completed')),
        ('Sold', jn.jn_stage in ('sold', 'in_production', 'completed')),
        ('Job Completed', jn.jn_stage = 'completed')
    ) as implied(stage, applies)
    where implied.applies
  ),
  first_reached as (
    select distinct on (reached.form_lead_id, reached.stage)
           reached.form_lead_id, reached.stage, reached.stage_source,
           least(reached.event_time, p_observed_at) as event_time, reached.value
    from reached
    order by reached.form_lead_id, reached.stage, reached.event_time
  )
  insert into public.meta_crm_event_deliveries (
    company_id, form_lead_id, stage, stage_source, event_time, value
  )
  select p_company_id, first_reached.form_lead_id, first_reached.stage,
         first_reached.stage_source, first_reached.event_time, first_reached.value
  from first_reached
  on conflict (form_lead_id, stage) do nothing;

  get diagnostics v_inserted = row_count;
  return v_inserted;
end;
$$;

-- -----------------------------------------------------------------------------
-- Claim a batch to send. Rows stuck in 'sending' for 10 minutes are reclaimed.
-- Returns only what the payload needs: the Meta lead ID and hashed-to-be
-- contact keys are read from the form lead, never from the ledger.
-- -----------------------------------------------------------------------------
create function public.claim_meta_crm_event_deliveries(
  p_limit integer,
  p_claimed_at timestamptz
) returns table (
  delivery_id uuid,
  meta_lead_id text,
  stage text,
  event_time timestamptz,
  value numeric,
  email_normalized text,
  phone_e164 text
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_limit < 1 or p_limit > 500 then
    raise exception 'Invalid claim limit';
  end if;

  return query
  with claimable as (
    select delivery.id
    from public.meta_crm_event_deliveries as delivery
    where delivery.status in ('pending', 'retryable_failed')
       or (delivery.status = 'sending' and delivery.last_attempted_at < p_claimed_at - interval '10 minutes')
    order by delivery.created_at
    limit p_limit
    for update skip locked
  ),
  claimed as (
    update public.meta_crm_event_deliveries as delivery
    set status = 'sending',
        attempt_count = delivery.attempt_count + 1,
        last_attempted_at = p_claimed_at,
        updated_at = p_claimed_at
    from claimable
    where delivery.id = claimable.id
    returning delivery.*
  )
  select claimed.id, form_lead.meta_lead_id, claimed.stage, claimed.event_time,
         claimed.value, form_lead.email_normalized, form_lead.phone_e164
  from claimed
  join public.meta_instant_form_leads as form_lead on form_lead.id = claimed.form_lead_id;
end;
$$;

create function public.complete_meta_crm_event_deliveries(
  p_delivery_ids uuid[],
  p_status text,
  p_meta_http_status integer,
  p_diagnostic text,
  p_completed_at timestamptz
) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated integer;
begin
  if p_status not in ('sent', 'retryable_failed', 'permanent_failed') then
    raise exception 'Invalid delivery status';
  end if;

  update public.meta_crm_event_deliveries as delivery
  set status = case
        -- Five tries is enough; after that the row needs a person.
        when p_status = 'retryable_failed' and delivery.attempt_count >= 5 then 'permanent_failed'
        else p_status
      end,
      meta_http_status = p_meta_http_status,
      meta_trace_id = case when p_status = 'sent' then pg_catalog.left(p_diagnostic, 128) end,
      last_error_category = case when p_status <> 'sent' then pg_catalog.left(p_diagnostic, 128) end,
      sent_at = case when p_status = 'sent' then p_completed_at else delivery.sent_at end,
      updated_at = p_completed_at
  where delivery.id = any(p_delivery_ids)
    and delivery.status = 'sending';

  get diagnostics v_updated = row_count;
  return v_updated;
end;
$$;

-- -----------------------------------------------------------------------------
-- Seed list for a value-based lookalike: JobNimbus customers who reached
-- quoted or beyond in the last p_months months, one row per contact, valued by
-- their best job. Quoted-only contacts carry a small floor value so Meta still
-- weights homeowners who got a quote above nothing. Paged by contact jnid,
-- since PostgREST caps one response at 1,000 rows.
-- -----------------------------------------------------------------------------
create function public.meta_seed_audience_rows(
  p_company_id uuid,
  p_months integer,
  p_quoted_floor_value numeric,
  p_after_jnid text,
  p_limit integer
) returns table (
  contact_jnid text,
  email_normalized text,
  phone_normalized text,
  first_name text,
  last_name text,
  zip text,
  state_text text,
  best_stage text,
  lookalike_value numeric
)
language sql
stable
security definer
set search_path = ''
as $$
  with jobs as (
    select job.primary_contact_jnid as contact_jnid, stage.stage,
           coalesce(job.approved_total, job.estimate_total, 0) as job_value
    from public.jn_jobs as job
    join public.jobnimbus_status_stages as stage
      on stage.status_name = job.status_name
     and (stage.company_id is null or stage.company_id = job.company_id)
    where job.company_id = p_company_id
      and job.primary_contact_jnid is not null
      and coalesce(job.jn_created_at, job.jn_updated_at) > pg_catalog.now() - pg_catalog.make_interval(months => p_months)
      and stage.stage in ('quoted', 'sold', 'in_production', 'completed')
  ),
  best as (
    select jobs.contact_jnid,
           case
             when pg_catalog.bool_or(jobs.stage = 'completed') then 'completed'
             when pg_catalog.bool_or(jobs.stage in ('sold', 'in_production')) then 'sold'
             else 'quoted'
           end as best_stage,
           pg_catalog.max(case when jobs.stage in ('sold', 'in_production', 'completed')
                               then jobs.job_value end) as sold_value
    from jobs
    group by jobs.contact_jnid
  )
  select contact.jnid, contact.email_normalized, contact.phone_normalized,
         contact.first_name, contact.last_name, contact.zip, contact.state_text,
         best.best_stage,
         case when best.best_stage = 'quoted' then p_quoted_floor_value
              else greatest(coalesce(best.sold_value, 0), p_quoted_floor_value)
         end
  from best
  join public.jn_contacts as contact
    on contact.company_id = p_company_id and contact.jnid = best.contact_jnid
  where not coalesce(contact.is_archived, false)
    and (contact.email_normalized is not null or contact.phone_normalized is not null)
    and (p_after_jnid is null or contact.jnid > p_after_jnid)
  order by contact.jnid
  limit least(greatest(p_limit, 1), 1000);
$$;

revoke all on function public.import_meta_instant_form_lead(
  uuid, text, text, text, text, text, text, text, text, text, text, boolean, timestamptz,
  jsonb, text, text, text, text, text, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.import_meta_instant_form_lead(
  uuid, text, text, text, text, text, text, text, text, text, text, boolean, timestamptz,
  jsonb, text, text, text, text, text, text, text, text, text
) to service_role;

revoke all on function public.queue_meta_crm_outcomes(uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.queue_meta_crm_outcomes(uuid, timestamptz) to service_role;

revoke all on function public.claim_meta_crm_event_deliveries(integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.claim_meta_crm_event_deliveries(integer, timestamptz) to service_role;

revoke all on function public.complete_meta_crm_event_deliveries(uuid[], text, integer, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.complete_meta_crm_event_deliveries(uuid[], text, integer, text, timestamptz)
  to service_role;

revoke all on function public.meta_seed_audience_rows(uuid, integer, numeric, text, integer)
  from public, anon, authenticated;
grant execute on function public.meta_seed_audience_rows(uuid, integer, numeric, text, integer) to service_role;
