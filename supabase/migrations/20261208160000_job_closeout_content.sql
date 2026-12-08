-- Marketing drafts from closed-out jobs.
--
-- When a closeout is submitted and the homeowner allowed photos, PIW drafts
-- three pieces from what the closeout already holds: a project post for the
-- website, a Facebook post and a Google Business Profile post. They are
-- drafts for a person to edit, approve and post; PIW publishes nothing.
--
-- Drafts use the town, the roof and the work done. They never use the
-- homeowner's name, the street address, prices or the internal production
-- notes, and nothing is drafted when the homeowner declined photos.

alter table public.job_closeout_settings
  -- How the company wants to sound, added to the drafting instructions.
  add column content_voice text
    check (content_voice is null or length(btrim(content_voice)) between 1 and 2000),
  -- The closing line on each draft, for example "Get My Free Roof Estimate".
  add column content_call_to_action text
    check (content_call_to_action is null or length(btrim(content_call_to_action)) between 1 and 120),
  add column content_link text
    check (content_link is null or (length(content_link) <= 300 and content_link ~ '^https://'));

alter table public.job_closeouts
  add column content_attempts smallint not null default 0 check (content_attempts >= 0),
  add column content_claimed_until timestamptz,
  add column content_drafted_at timestamptz,
  add column content_error text check (content_error is null or length(content_error) <= 500);

create index job_closeouts_content_work on public.job_closeouts(submitted_at)
  where status = 'submitted' and photo_release = 'granted' and content_drafted_at is null;

create table public.job_closeout_content_drafts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  closeout_id uuid not null references public.job_closeouts(id) on delete cascade,
  channel text not null check (channel in ('project_post', 'facebook', 'google_business')),
  title text check (title is null or length(btrim(title)) between 1 and 200),
  body text not null check (length(btrim(body)) between 1 and 8000),
  -- 'model' when a language model wrote it, 'template' for the built-in wording.
  source text not null check (source in ('template', 'model')),
  model text check (model is null or length(model) <= 80),
  status text not null default 'draft' check (status in ('draft', 'approved', 'dismissed')),
  version integer not null default 1 check (version > 0),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default clock_timestamp(),
  unique (closeout_id, channel),
  check ((status = 'draft') = (reviewed_at is null))
);

create index job_closeout_content_drafts_review on public.job_closeout_content_drafts(company_id, created_at desc)
  where status = 'draft';

alter table public.job_closeout_content_drafts enable row level security;

revoke all on public.job_closeout_content_drafts from public, anon, authenticated;
grant select on public.job_closeout_content_drafts to authenticated;
grant all on public.job_closeout_content_drafts to service_role;

create policy "managers read closeout content drafts" on public.job_closeout_content_drafts
  for select to authenticated using (company_id = (select public.current_company_id()));

-- A manager edits a draft, approves it or sets it aside. Editing an approved
-- draft keeps it approved; only the wording changes.
create function public.save_job_closeout_content_draft(
  p_draft_id uuid,
  p_expected_version integer,
  p_title text,
  p_body text,
  p_status text
) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid := private.closeout_manager_company();
  v_draft public.job_closeout_content_drafts%rowtype;
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
  v_body text := btrim(coalesce(p_body, ''));
begin
  select * into v_draft from public.job_closeout_content_drafts
  where id = p_draft_id and company_id = v_company
  for update;
  if not found then
    raise exception 'Draft access required' using errcode = '42501';
  end if;
  if p_expected_version is distinct from v_draft.version then
    raise exception 'This draft changed on another screen. Reload to see the latest.' using errcode = '40001';
  end if;
  if p_status is null or p_status not in ('draft', 'approved', 'dismissed') then
    raise exception 'Choose what to do with the draft' using errcode = '22023';
  end if;
  if length(v_body) not between 1 and 8000 or (v_title is not null and length(v_title) > 200) then
    raise exception 'Check the length of the draft' using errcode = '22023';
  end if;

  update public.job_closeout_content_drafts set
    title = v_title,
    body = v_body,
    status = p_status,
    reviewed_by = case when p_status = 'draft' then null else auth.uid() end,
    reviewed_at = case
      when p_status = 'draft' then null
      when p_status = v_draft.status then v_draft.reviewed_at
      else clock_timestamp() end,
    version = version + 1,
    updated_by = auth.uid(),
    updated_at = clock_timestamp()
  where id = v_draft.id;

  if p_status is distinct from v_draft.status then
    insert into public.audit_log (company_id, actor_id, action, entity_type, entity_id, metadata)
    values (v_company, auth.uid(), 'job_closeout_content_' || p_status, 'job_closeout_content_draft', v_draft.id,
      jsonb_build_object('channel', v_draft.channel, 'closeout_id', v_draft.closeout_id));
  end if;
  return v_draft.version + 1;
end $$;

-- Submitted closeouts with photo permission and no drafts yet. Three tries,
-- ten minutes apart, then the closeout is left for a person to look at.
create function public.claim_job_closeout_content(p_limit integer default 3)
returns setof public.job_closeouts
language sql security definer set search_path = '' as $$
  update public.job_closeouts as c set
    content_attempts = c.content_attempts + 1,
    content_claimed_until = clock_timestamp() + interval '10 minutes',
    content_error = null
  where c.id in (
    select id from public.job_closeouts
    where status = 'submitted'
      and photo_release = 'granted'
      and content_drafted_at is null
      and content_attempts < 3
      and (content_claimed_until is null or content_claimed_until < clock_timestamp())
    order by submitted_at
    limit greatest(1, least(coalesce(p_limit, 3), 10))
    for update skip locked
  )
  returning c.*
$$;

revoke all on function
  public.save_job_closeout_content_draft(uuid, integer, text, text, text),
  public.claim_job_closeout_content(integer)
from public, anon, authenticated;

grant execute on function public.save_job_closeout_content_draft(uuid, integer, text, text, text) to authenticated;
grant execute on function public.claim_job_closeout_content(integer) to service_role;
