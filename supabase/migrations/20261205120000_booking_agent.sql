-- Appointment-setting conversation engine: per-company switch, approved
-- answers, conversation state, an append-only decision ledger and replies
-- waiting for a person. Every company starts in mode 'off'. Nothing here
-- sends a message, books an appointment or enables anything.

create table public.booking_agent_settings (
  company_id uuid primary key references public.companies(id) on delete cascade,
  mode text not null default 'off' check (mode in ('off', 'shadow', 'draft', 'auto')),
  service_states text[] not null default '{}' check (service_states <@ array[
    'AL','AK','AZ','AR','CA','CO','CT','DE','DC','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO',
    'MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY']::text[]),
  languages text[] not null default '{en}' check (languages <@ array['en', 'es']::text[] and 'en' = any(languages)),
  min_confidence numeric(3, 2) not null default 0.50 check (min_confidence between 0 and 1),
  max_replies_per_day integer not null default 8 check (max_replies_per_day between 1 and 20),
  max_unclear integer not null default 2 check (max_unclear between 1 and 5),
  slots_to_offer integer not null default 3 check (slots_to_offer between 1 and 5),
  updated_by uuid references public.admin_profiles(id),
  updated_at timestamptz not null default now()
);

create table public.booking_agent_knowledge (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  key text not null check (key in ('price', 'financing', 'warranty', 'credentials', 'who', 'process', 'insurance', 'service_not_offered')),
  body text not null check (length(trim(body)) between 1 and 320),
  status text not null default 'draft' check (status in ('draft', 'approved', 'retired')),
  created_by uuid references public.admin_profiles(id),
  approved_by uuid references public.admin_profiles(id),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  check ((status = 'draft') = (approved_at is null and approved_by is null) or status = 'retired')
);
-- One live answer per question per company.
create unique index booking_agent_knowledge_one_approved on public.booking_agent_knowledge(company_id, key) where status = 'approved';

create table public.booking_agent_sessions (
  company_id uuid not null references public.companies(id) on delete cascade,
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  lead_id uuid not null references public.leads(id) on delete cascade,
  stage text not null check (stage in ('idle', 'offered', 'awaiting_confirm', 'booked', 'handed_off', 'closed')),
  state jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (company_id, phone_e164)
);

create table public.booking_agent_turns (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  provider_sid text not null,
  mode text not null check (mode in ('shadow', 'draft', 'auto')),
  gate text,
  interpretation jsonb,
  actions jsonb not null default '[]'::jsonb,
  reply_key text,
  reply_body text,
  reply_disposition text not null check (reply_disposition in ('none', 'sent', 'drafted', 'shadow', 'deferred_quiet_hours')),
  state_before jsonb not null,
  state_after jsonb not null,
  interpreter_kind text,
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  fell_back boolean not null default false,
  latency_ms integer not null check (latency_ms >= 0),
  created_at timestamptz not null default clock_timestamp(),
  -- A carrier redelivery is the same turn.
  unique (company_id, provider_sid),
  check ((reply_body is null) = (reply_disposition = 'none'))
);
create index booking_agent_turns_lead_idx on public.booking_agent_turns(company_id, lead_id, created_at desc);
create index booking_agent_turns_usage_idx on public.booking_agent_turns(company_id, created_at);

create table public.booking_agent_drafts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  turn_id uuid not null unique references public.booking_agent_turns(id) on delete cascade,
  body text not null check (length(trim(body)) > 0),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'expired')),
  not_before timestamptz not null default now(),
  decided_by uuid references public.admin_profiles(id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  check ((status = 'pending') = (decided_at is null))
);
create index booking_agent_drafts_pending_idx on public.booking_agent_drafts(company_id, created_at) where status = 'pending';

-- The ledger is evidence. Nobody edits or removes a recorded decision,
-- including the service role; removing a company or lead still cascades.
create function private.booking_agent_turns_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'booking agent turns are append-only' using errcode = '42501';
end;
$$;
create trigger booking_agent_turns_no_update before update on public.booking_agent_turns
  for each row execute function private.booking_agent_turns_immutable();

-- Stores one decision and the conversation state it produced, together.
-- Returns the earlier turn's id when this provider message was already recorded.
create function public.record_booking_agent_turn(p_turn jsonb, p_draft_body text default null, p_draft_not_before timestamptz default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid := (p_turn ->> 'company_id')::uuid;
  v_lead uuid := (p_turn ->> 'lead_id')::uuid;
  v_phone text := p_turn ->> 'phone_e164';
  v_id uuid;
begin
  if not exists (select 1 from public.leads where id = v_lead and company_id = v_company) then
    raise exception 'lead does not belong to company' using errcode = '42501';
  end if;
  if not exists (select 1 from public.booking_agent_settings where company_id = v_company and mode <> 'off') then
    raise exception 'booking agent is off for this company' using errcode = '42501';
  end if;

  insert into public.booking_agent_turns(
    company_id, lead_id, phone_e164, provider_sid, mode, gate, interpretation, actions, reply_key, reply_body,
    reply_disposition, state_before, state_after, interpreter_kind, input_tokens, output_tokens, fell_back, latency_ms)
  values (
    v_company, v_lead, v_phone, p_turn ->> 'provider_sid', p_turn ->> 'mode', p_turn ->> 'gate', p_turn -> 'interpretation',
    coalesce(p_turn -> 'actions', '[]'::jsonb), p_turn ->> 'reply_key', p_turn ->> 'reply_body', p_turn ->> 'reply_disposition',
    p_turn -> 'state_before', p_turn -> 'state_after', p_turn ->> 'interpreter_kind',
    coalesce((p_turn ->> 'input_tokens')::integer, 0), coalesce((p_turn ->> 'output_tokens')::integer, 0),
    coalesce((p_turn ->> 'fell_back')::boolean, false), (p_turn ->> 'latency_ms')::integer)
  on conflict (company_id, provider_sid) do nothing
  returning id into v_id;

  if v_id is null then
    select id into v_id from public.booking_agent_turns where company_id = v_company and provider_sid = p_turn ->> 'provider_sid';
    return v_id;
  end if;

  insert into public.booking_agent_sessions(company_id, phone_e164, lead_id, stage, state, updated_at)
  values (v_company, v_phone, v_lead, p_turn -> 'state_after' ->> 'stage', p_turn -> 'state_after', clock_timestamp())
  on conflict (company_id, phone_e164) do update
    set lead_id = excluded.lead_id, stage = excluded.stage, state = excluded.state, updated_at = excluded.updated_at;

  if p_draft_body is not null then
    insert into public.booking_agent_drafts(company_id, lead_id, turn_id, body, not_before)
    values (v_company, v_lead, v_id, p_draft_body, coalesce(p_draft_not_before, now()));
  end if;
  return v_id;
end;
$$;

alter table public.booking_agent_settings enable row level security;
alter table public.booking_agent_knowledge enable row level security;
alter table public.booking_agent_sessions enable row level security;
alter table public.booking_agent_turns enable row level security;
alter table public.booking_agent_drafts enable row level security;

revoke all on public.booking_agent_settings, public.booking_agent_knowledge, public.booking_agent_sessions,
  public.booking_agent_turns, public.booking_agent_drafts from public, anon, authenticated;
grant all on public.booking_agent_settings, public.booking_agent_knowledge, public.booking_agent_sessions,
  public.booking_agent_turns, public.booking_agent_drafts to service_role;
grant select on public.booking_agent_settings, public.booking_agent_knowledge, public.booking_agent_sessions,
  public.booking_agent_turns, public.booking_agent_drafts to authenticated;

create policy "admins read booking agent settings" on public.booking_agent_settings for select to authenticated
  using (company_id = (select public.current_member_company_id()) and (select public.has_company_role('company_admin')));
create policy "admins read booking agent knowledge" on public.booking_agent_knowledge for select to authenticated
  using (company_id = (select public.current_member_company_id()) and (select public.has_company_role('company_admin')));
create policy "managers read booking agent sessions" on public.booking_agent_sessions for select to authenticated
  using (company_id = (select public.current_member_company_id()) and (select public.has_company_role('manager')));
create policy "managers read booking agent turns" on public.booking_agent_turns for select to authenticated
  using (company_id = (select public.current_member_company_id()) and (select public.has_company_role('manager')));
create policy "managers read booking agent drafts" on public.booking_agent_drafts for select to authenticated
  using (company_id = (select public.current_member_company_id()) and (select public.has_company_role('manager')));

revoke all on function private.booking_agent_turns_immutable() from public, anon, authenticated;
revoke all on function public.record_booking_agent_turn(jsonb, text, timestamptz) from public, anon, authenticated;
grant execute on function public.record_booking_agent_turn(jsonb, text, timestamptz) to service_role;

-- Per-company usage for metering and unit economics. Counts only; no message text.
create view public.booking_agent_usage_daily with (security_invoker = true) as
select
  company_id,
  (created_at at time zone 'UTC')::date as day,
  mode,
  coalesce(interpreter_kind, 'none') as interpreter_kind,
  count(*) as turns,
  count(*) filter (where reply_disposition = 'sent') as replies_sent,
  count(*) filter (where reply_disposition = 'drafted') as replies_drafted,
  count(*) filter (where actions @> '[{"type":"handoff"}]') as handoffs,
  count(*) filter (where actions @> '[{"type":"reserve","outcome":{"status":"booked"}}]') as bookings,
  count(*) filter (where actions @> '[{"type":"suppress"}]') as opt_outs,
  count(*) filter (where fell_back) as interpreter_fallbacks,
  sum(input_tokens) as input_tokens,
  sum(output_tokens) as output_tokens,
  percentile_cont(0.95) within group (order by latency_ms) as p95_latency_ms
from public.booking_agent_turns
group by 1, 2, 3, 4;
revoke all on public.booking_agent_usage_daily from public, anon;
grant select on public.booking_agent_usage_daily to authenticated, service_role;
