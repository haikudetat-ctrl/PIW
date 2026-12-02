-- Auto-drawn roof drafts for ActiveProspect (LeadConduit) leads.
--
-- Every non-test LeadConduit intake with an address gets one queue row in
-- roof_auto_drafts. A scheduled worker (roof-auto-draft-sweeper) geocodes the
-- address, draws the roof and saves it to roof_measurements with
-- origin = 'auto'. An auto drawing stays an unreviewed draft until a person
-- saves it from the measuring page, which stamps reviewed_at/reviewed_by.
--
-- Nothing is queued until the worker runs with ROOF_AUTO_DRAFTS_ENABLED and a
-- start time (ROOF_AUTO_DRAFTS_START_AT): only intakes on or after that time
-- are queued, so switching it on does not backfill old leads.
--
-- Retention follows the LeadConduit contact rule (30 days delivered, 90 days
-- otherwise): once the intake's address is redacted, the unreviewed draft is
-- deleted. Google's Solar response is cleared from auto drafts after 30 days.

alter table public.roof_measurements
  add column origin text not null default 'staff' check (origin in ('staff', 'auto')),
  add column engine text check (engine is null or engine in ('solar', 'lidar')),
  -- Things a reviewer should look at first, e.g. Solar picked a building far
  -- from the address point. Plain sentences written by the worker.
  add column review_flags jsonb not null default '[]'::jsonb check (jsonb_typeof(review_flags) = 'array'),
  add column reviewed_at timestamptz,
  add column reviewed_by uuid references public.admin_profiles(id) on delete set null;

create index roof_measurements_unreviewed_auto_idx
  on public.roof_measurements(company_id, created_at desc)
  where origin = 'auto' and reviewed_at is null;

-- People can't create auto drafts or change a drawing's origin; saving an
-- auto draft as a signed-in person marks it reviewed by them.
create function public.roof_measurements_guard_origin()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Only statements run directly by signed-in users are guarded; the
  -- worker's security-definer functions run as their owner.
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.origin := 'staff';
    new.engine := null;
    new.review_flags := '[]'::jsonb;
    new.reviewed_at := null;
    new.reviewed_by := null;
    return new;
  end if;
  new.origin := old.origin;
  new.engine := old.engine;
  new.review_flags := old.review_flags;
  if old.origin = 'auto' then
    new.reviewed_at := coalesce(old.reviewed_at, now());
    new.reviewed_by := coalesce(old.reviewed_by, (select auth.uid()));
  else
    new.reviewed_at := old.reviewed_at;
    new.reviewed_by := old.reviewed_by;
  end if;
  return new;
end;
$$;

create trigger roof_measurements_guard_origin
  before insert or update on public.roof_measurements
  for each row execute function public.roof_measurements_guard_origin();

create table public.roof_auto_drafts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  source text not null check (source in ('leadconduit')),
  -- LeadConduit's lead id (leadconduit_events.lead_id).
  source_lead_id text not null check (length(trim(source_lead_id)) > 0),
  leadconduit_event_id uuid references public.leadconduit_events(id) on delete set null,
  status text not null default 'queued' check (status in (
    'queued',        -- waiting for the worker
    'drafted',       -- drawing saved (roof_measurement_id)
    'not_found',     -- the address didn't geocode
    'out_of_area',   -- geocoded outside the states we draw
    'no_coverage',   -- no engine had roof data there
    'over_budget',   -- monthly Solar cap reached; left for a manual re-queue
    'failed',        -- gave up after repeated errors
    'purged'         -- removed under the contact retention rule
  )),
  engine text check (engine is null or engine in ('solar', 'lidar')),
  attempts integer not null default 0 check (attempts >= 0),
  error_category text,
  roof_measurement_id uuid references public.roof_measurements(id) on delete set null,
  next_attempt_at timestamptz not null default now(),
  claimed_at timestamptz,
  first_attempt_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, source, source_lead_id)
);

create index roof_auto_drafts_queue_idx
  on public.roof_auto_drafts(company_id, next_attempt_at)
  where status = 'queued';

create trigger roof_auto_drafts_touch
  before update on public.roof_auto_drafts
  for each row execute function public.roof_measurements_touch();

alter table public.roof_auto_drafts enable row level security;
revoke all on public.roof_auto_drafts from anon, authenticated;
grant select on public.roof_auto_drafts to authenticated;
grant all on public.roof_auto_drafts to service_role;

create policy "members read company roof auto drafts" on public.roof_auto_drafts
  for select to authenticated
  using (company_id = (select public.current_company_id()));

-- Queue intakes received since p_since. Idempotent.
create function public.enqueue_leadconduit_roof_auto_drafts(
  p_company_id uuid,
  p_since timestamptz,
  p_limit integer default 500
) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_limit < 1 or p_limit > 5000 then
    raise exception 'Roof auto-draft enqueue limit out of range';
  end if;
  with candidates as (
    select distinct on (e.lead_id) e.id, e.lead_id
    from public.leadconduit_events as e
    where e.company_id = p_company_id
      and e.event_type = 'checkpoint_intake'
      and not e.is_test
      and e.lead_id is not null
      and e.submitted_address is not null
      and length(trim(e.submitted_address)) > 0
      and e.occurred_at >= p_since
      and not exists (
        select 1 from public.roof_auto_drafts as d
        where d.company_id = e.company_id and d.source = 'leadconduit' and d.source_lead_id = e.lead_id
      )
    order by e.lead_id, e.occurred_at
    limit p_limit
  )
  insert into public.roof_auto_drafts(company_id, source, source_lead_id, leadconduit_event_id)
  select p_company_id, 'leadconduit', c.lead_id, c.id from candidates as c
  on conflict (company_id, source, source_lead_id) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Claim queued drafts for one worker run. A claim older than 15 minutes is
-- treated as abandoned. Retries go first; new drafts are limited so that no
-- more than p_daily_limit are started in any 24 hours.
create function public.claim_roof_auto_drafts(
  p_company_id uuid,
  p_limit integer,
  p_daily_limit integer
) returns table (id uuid, source_lead_id text, address text, attempts integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_started integer;
  v_retry_ids uuid[];
  v_fresh_ids uuid[];
begin
  if p_limit < 1 or p_limit > 100 or p_daily_limit < 0 then
    raise exception 'Roof auto-draft claim limits out of range';
  end if;
  select count(*)::integer into v_started from public.roof_auto_drafts as d
  where d.company_id = p_company_id and d.first_attempt_at > now() - interval '24 hours';

  select coalesce(array_agg(r.id), '{}') into v_retry_ids from (
    select d.id from public.roof_auto_drafts as d
    where d.company_id = p_company_id and d.status = 'queued'
      and d.first_attempt_at is not null and d.next_attempt_at <= now()
      and (d.claimed_at is null or d.claimed_at < now() - interval '15 minutes')
    order by d.next_attempt_at
    limit p_limit
    for update skip locked
  ) as r;

  select coalesce(array_agg(f.id), '{}') into v_fresh_ids from (
    select d.id from public.roof_auto_drafts as d
    where d.company_id = p_company_id and d.status = 'queued'
      and d.first_attempt_at is null and d.next_attempt_at <= now()
      and (d.claimed_at is null or d.claimed_at < now() - interval '15 minutes')
    order by d.created_at
    limit greatest(0, least(p_limit - cardinality(v_retry_ids), p_daily_limit - v_started))
    for update skip locked
  ) as f;

  return query
  with claimed as (
    update public.roof_auto_drafts as d
    set claimed_at = now(),
        attempts = d.attempts + 1,
        first_attempt_at = coalesce(d.first_attempt_at, now())
    where d.id = any(v_retry_ids || v_fresh_ids)
    returning d.id, d.source_lead_id, d.leadconduit_event_id, d.attempts
  )
  select c.id, c.source_lead_id, e.submitted_address, c.attempts
  from claimed as c
  left join public.leadconduit_events as e on e.id = c.leadconduit_event_id;
end;
$$;

-- Settle one claimed draft. With p_measurement, the drawing is saved as an
-- unreviewed auto draft in the same transaction.
create function public.settle_roof_auto_draft(
  p_id uuid,
  p_status text,
  p_engine text default null,
  p_error_category text default null,
  p_retry_after interval default null,
  p_measurement jsonb default null
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_draft public.roof_auto_drafts%rowtype;
  v_measurement_id uuid;
begin
  select * into v_draft from public.roof_auto_drafts where id = p_id for update;
  if not found then
    raise exception 'Roof auto draft not found';
  end if;
  if v_draft.status <> 'queued' then
    return v_draft.roof_measurement_id;
  end if;

  if p_retry_after is not null then
    update public.roof_auto_drafts
    set claimed_at = null, next_attempt_at = now() + p_retry_after,
        error_category = p_error_category, engine = coalesce(p_engine, engine)
    where id = p_id;
    return null;
  end if;

  if p_status = 'drafted' then
    if p_measurement is null then
      raise exception 'A drafted roof needs a measurement';
    end if;
    insert into public.roof_measurements(
      company_id, origin, engine, address, latitude, longitude,
      solar_building_name, solar_imagery_date, solar_response, drawing,
      stories, waste_percent, total_sloped_sqft, squares, predominant_pitch_rise,
      lengths_ft, review_flags
    ) values (
      v_draft.company_id, 'auto', p_engine,
      p_measurement->>'address',
      (p_measurement->>'latitude')::double precision,
      (p_measurement->>'longitude')::double precision,
      p_measurement->>'solarBuildingName',
      nullif(p_measurement->>'solarImageryDate', '')::date,
      case when jsonb_typeof(p_measurement->'solarResponse') = 'object' then p_measurement->'solarResponse' end,
      p_measurement->'drawing',
      'unknown',
      (p_measurement->>'wastePercent')::numeric,
      round((p_measurement->>'totalSlopedSqft')::numeric, 2),
      round((p_measurement->>'squares')::numeric, 2),
      nullif(p_measurement->>'predominantPitchRise', '')::integer,
      coalesce(p_measurement->'lengthsFt', '{}'::jsonb),
      coalesce(p_measurement->'reviewFlags', '[]'::jsonb)
    ) returning id into v_measurement_id;
  elsif p_status not in ('not_found', 'out_of_area', 'no_coverage', 'over_budget', 'failed') then
    raise exception 'Unknown roof auto-draft status';
  end if;

  update public.roof_auto_drafts
  set status = p_status, engine = p_engine, error_category = p_error_category,
      roof_measurement_id = v_measurement_id, claimed_at = null
  where id = p_id;
  return v_measurement_id;
end;
$$;

-- Retention: delete unreviewed auto drafts once their intake's address has
-- been redacted, and clear Google Solar responses from auto drafts after 30
-- days. Reviewed drafts are the company's own work and stay.
create function public.purge_roof_auto_drafts(p_company_id uuid)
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

revoke all on function public.enqueue_leadconduit_roof_auto_drafts(uuid, timestamptz, integer) from public, anon, authenticated;
revoke all on function public.claim_roof_auto_drafts(uuid, integer, integer) from public, anon, authenticated;
revoke all on function public.settle_roof_auto_draft(uuid, text, text, text, interval, jsonb) from public, anon, authenticated;
revoke all on function public.purge_roof_auto_drafts(uuid) from public, anon, authenticated;
grant execute on function public.enqueue_leadconduit_roof_auto_drafts(uuid, timestamptz, integer) to service_role;
grant execute on function public.claim_roof_auto_drafts(uuid, integer, integer) to service_role;
grant execute on function public.settle_roof_auto_draft(uuid, text, text, text, interval, jsonb) to service_role;
grant execute on function public.purge_roof_auto_drafts(uuid) to service_role;
