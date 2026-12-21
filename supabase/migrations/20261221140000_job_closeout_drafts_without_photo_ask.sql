-- Marketing drafts no longer wait for the homeowner to be asked about photos.
--
-- AllSeason's position (Dec 15 call) is that exterior photos of a finished
-- roof need no homeowner consent, so a closeout submitted without asking
-- ("not_asked") is drafted like one where photos were allowed. A homeowner
-- who said no ("declined") still gets nothing drafted. Drafts stay drafts:
-- nothing is published from here, and they never name the homeowner or the
-- street.

drop index if exists public.job_closeouts_content_work;
create index job_closeouts_content_work on public.job_closeouts(submitted_at)
  where status = 'submitted' and photo_release <> 'declined' and content_drafted_at is null;

create or replace function public.claim_job_closeout_content(p_limit integer default 3)
returns setof public.job_closeouts
language sql security definer set search_path = '' as $$
  update public.job_closeouts as c set
    content_attempts = c.content_attempts + 1,
    content_claimed_until = clock_timestamp() + interval '10 minutes',
    content_error = null
  where c.id in (
    select id from public.job_closeouts
    where status = 'submitted'
      and photo_release <> 'declined'
      and content_drafted_at is null
      and content_attempts < 3
      and (content_claimed_until is null or content_claimed_until < clock_timestamp())
    order by submitted_at
    limit greatest(1, least(coalesce(p_limit, 3), 10))
    for update skip locked
  )
  returning c.*
$$;

create or replace function public.redraft_job_closeout_content(p_closeout_id uuid) returns void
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
  if v_closeout.status <> 'submitted' or v_closeout.photo_release = 'declined' then
    raise exception 'Drafts are only written for submitted closeouts whose homeowner did not decline photos' using errcode = '22023';
  end if;

  delete from public.job_closeout_content_drafts where closeout_id = v_closeout.id;
  update public.job_closeouts set
    content_drafted_at = null, content_attempts = 0, content_claimed_until = null, content_error = null
  where id = v_closeout.id;

  insert into public.audit_log (company_id, actor_id, action, entity_type, entity_id)
  values (v_company, auth.uid(), 'job_closeout_content_redraft_requested', 'job_closeout', v_closeout.id);
end $$;
