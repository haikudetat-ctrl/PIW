-- Better marketing drafts from closeouts.
--
-- The first drafts read like a spec sheet: with only the roof's size and
-- pitch to go on, that is all a draft could talk about. This gives the
-- drafting step a story to tell and what it needs for search:
--
-- - two questions on the closeout form: why the homeowner replaced the roof
--   and what the crew found
-- - facts about the company a draft may use on every job
-- - a meta description, a URL slug and photo alt text on the website post
-- - a way for a manager to have the drafts written again

alter table public.job_closeout_settings
  -- Facts true of every job that a draft may state: credentials, years in
  -- business, financing, service area, license number. One per line.
  add column content_company_facts text
    check (content_company_facts is null or length(btrim(content_company_facts)) between 1 and 4000);

alter table public.job_closeouts
  -- Why the homeowner replaced the roof, in the manager's words.
  add column replacement_reason text
    check (replacement_reason is null or length(replacement_reason) <= 280),
  -- What the crew found once the old roof was off, and what they did about it.
  add column crew_findings text
    check (crew_findings is null or length(crew_findings) <= 500);

alter table public.job_closeout_content_drafts
  add column meta_description text
    check (meta_description is null or length(btrim(meta_description)) between 1 and 200),
  add column slug text
    check (slug is null or slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) <= 80),
  add column image_alt_text text
    check (image_alt_text is null or length(btrim(image_alt_text)) between 1 and 200);

-- Same function as before, now also saving the two story fields.
create or replace function public.save_job_closeout(p_closeout_id uuid, p_expected_version integer, p_fields jsonb)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid := private.closeout_manager_company();
  v_closeout public.job_closeouts%rowtype;
  v_completed date;
  v_punch text;
  v_reason text;
  v_photos text[];
begin
  if p_fields is null or jsonb_typeof(p_fields) <> 'object' then
    raise exception 'Closeout fields are required' using errcode = '22023';
  end if;
  v_closeout := private.lock_draft_closeout(v_company, p_closeout_id, p_expected_version);

  v_completed := nullif(p_fields ->> 'install_completed_on', '')::date;
  v_punch := nullif(btrim(coalesce(p_fields ->> 'punch_items', '')), '');
  v_reason := nullif(btrim(coalesce(p_fields ->> 'homeowner_unavailable_reason', '')), '');

  -- The homeowner signed a completion date and a list of open items.
  if v_closeout.homeowner_signed_at is not null
    and (v_completed is distinct from v_closeout.install_completed_on
      or v_punch is distinct from v_closeout.punch_items) then
    raise exception 'Clear the homeowner sign-off before changing what they signed' using errcode = '22023';
  end if;
  if v_closeout.homeowner_signed_at is not null and v_reason is not null then
    raise exception 'The homeowner already signed' using errcode = '22023';
  end if;

  select coalesce(array_agg(value order by ordinality), '{}') into v_photos
  from jsonb_array_elements_text(coalesce(p_fields -> 'selected_photo_jnids', '[]'::jsonb)) with ordinality;
  if exists (
    select 1 from unnest(v_photos) as chosen(file_jnid)
    where not exists (
      select 1 from public.job_closeout_photos as photo
      where photo.closeout_id = v_closeout.id and photo.file_jnid = chosen.file_jnid and photo.outcome = 'ready'
    )
  ) then
    raise exception 'Choose photos from this job' using errcode = '22023';
  end if;

  update public.job_closeouts set
    install_started_on = nullif(p_fields ->> 'install_started_on', '')::date,
    install_completed_on = v_completed,
    crew = nullif(btrim(coalesce(p_fields ->> 'crew', '')), ''),
    squares_installed = nullif(p_fields ->> 'squares_installed', '')::numeric,
    layers_removed = nullif(p_fields ->> 'layers_removed', '')::smallint,
    decking_sheets_replaced = nullif(p_fields ->> 'decking_sheets_replaced', '')::smallint,
    checklist = coalesce(p_fields -> 'checklist', '{}'::jsonb),
    punch_items = v_punch,
    production_notes = nullif(btrim(coalesce(p_fields ->> 'production_notes', '')), ''),
    feature_note = nullif(btrim(coalesce(p_fields ->> 'feature_note', '')), ''),
    replacement_reason = nullif(btrim(coalesce(p_fields ->> 'replacement_reason', '')), ''),
    crew_findings = nullif(btrim(coalesce(p_fields ->> 'crew_findings', '')), ''),
    selected_photo_jnids = v_photos,
    homeowner_unavailable_reason = v_reason,
    version = version + 1,
    updated_by = auth.uid(),
    updated_at = clock_timestamp()
  where id = v_closeout.id;

  return v_closeout.version + 1;
end $$;

-- The draft editor now also saves the website post's search fields. The new
-- arguments default to null so a caller that does not send them still works.
drop function public.save_job_closeout_content_draft(uuid, integer, text, text, text);

create function public.save_job_closeout_content_draft(
  p_draft_id uuid,
  p_expected_version integer,
  p_title text,
  p_body text,
  p_status text,
  p_meta_description text default null,
  p_slug text default null,
  p_image_alt_text text default null
) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid := private.closeout_manager_company();
  v_draft public.job_closeout_content_drafts%rowtype;
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
  v_body text := btrim(coalesce(p_body, ''));
  v_meta text := nullif(btrim(coalesce(p_meta_description, '')), '');
  v_slug text := nullif(btrim(coalesce(p_slug, '')), '');
  v_alt text := nullif(btrim(coalesce(p_image_alt_text, '')), '');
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
  if (v_meta is not null and length(v_meta) > 200) or (v_alt is not null and length(v_alt) > 200) then
    raise exception 'Keep the description and the alt text under 200 characters' using errcode = '22023';
  end if;
  if v_slug is not null and (length(v_slug) > 80 or v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$') then
    raise exception 'The page address can use lowercase letters, numbers and hyphens' using errcode = '22023';
  end if;

  update public.job_closeout_content_drafts set
    title = v_title,
    body = v_body,
    meta_description = v_meta,
    slug = v_slug,
    image_alt_text = v_alt,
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

-- Throws away a closeout's drafts, edited or not, and queues it to be
-- drafted again. For a manager who changed the story or the company facts.
create function public.redraft_job_closeout_content(p_closeout_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid := private.closeout_manager_company();
  v_closeout public.job_closeouts%rowtype;
begin
  select * into v_closeout from public.job_closeouts
  where id = p_closeout_id and company_id = v_company
  for update;
  if not found then
    raise exception 'Closeout access required' using errcode = '42501';
  end if;
  if v_closeout.status <> 'submitted' or v_closeout.photo_release <> 'granted' then
    raise exception 'Drafts are only written for submitted closeouts with photo permission' using errcode = '22023';
  end if;

  delete from public.job_closeout_content_drafts where closeout_id = v_closeout.id;
  update public.job_closeouts set
    content_drafted_at = null, content_attempts = 0, content_claimed_until = null, content_error = null
  where id = v_closeout.id;

  insert into public.audit_log (company_id, actor_id, action, entity_type, entity_id)
  values (v_company, auth.uid(), 'job_closeout_content_redraft_requested', 'job_closeout', v_closeout.id);
end $$;

-- A submitted closeout is locked, but its story can still be filled in
-- afterward: these two fields only feed the marketing drafts.
create function public.save_job_closeout_story(p_closeout_id uuid, p_replacement_reason text, p_crew_findings text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid := private.closeout_manager_company();
  v_reason text := nullif(btrim(coalesce(p_replacement_reason, '')), '');
  v_findings text := nullif(btrim(coalesce(p_crew_findings, '')), '');
begin
  if length(coalesce(v_reason, '')) > 280 or length(coalesce(v_findings, '')) > 500 then
    raise exception 'Keep the answers shorter' using errcode = '22023';
  end if;
  update public.job_closeouts set
    replacement_reason = v_reason, crew_findings = v_findings,
    updated_by = auth.uid(), updated_at = clock_timestamp()
  where id = p_closeout_id and company_id = v_company;
  if not found then
    raise exception 'Closeout access required' using errcode = '42501';
  end if;
end $$;

revoke all on function
  public.save_job_closeout_content_draft(uuid, integer, text, text, text, text, text, text),
  public.redraft_job_closeout_content(uuid),
  public.save_job_closeout_story(uuid, text, text)
from public, anon, authenticated;

grant execute on function
  public.save_job_closeout_content_draft(uuid, integer, text, text, text, text, text, text),
  public.redraft_job_closeout_content(uuid),
  public.save_job_closeout_story(uuid, text, text)
to authenticated;
