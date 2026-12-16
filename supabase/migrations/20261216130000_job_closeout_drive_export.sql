-- Job photos out to Google Drive.
--
-- Closeout photos in PIW are two small copies: a thumbnail and a 1400px print
-- copy. Marketing needs the full-size originals somewhere a person can pick,
-- color correct and watermark them. Once a closeout's photos are prepared,
-- the worker copies the originals from JobNimbus into one Drive folder per
-- job, with the location data removed, and adds a short job card. Nothing
-- comes back from Drive: finished images are uploaded to the page by hand.
--
-- The export runs for a company only once drive_parent_folder_id is set.

alter table public.job_closeout_settings
  -- The Drive folder job folders are created in. The id is the last part of
  -- the folder's address in Drive.
  add column drive_parent_folder_id text
    check (drive_parent_folder_id is null or drive_parent_folder_id ~ '^[A-Za-z0-9_-]{10,200}$');

alter table public.job_closeouts
  add column drive_attempts smallint not null default 0 check (drive_attempts >= 0),
  add column drive_claimed_until timestamptz,
  add column drive_exported_at timestamptz,
  add column drive_folder_id text check (drive_folder_id is null or length(drive_folder_id) <= 200),
  add column drive_error text check (drive_error is null or length(drive_error) <= 500);

create index job_closeouts_drive_work on public.job_closeouts(created_at)
  where photos_status = 'ready' and drive_exported_at is null;

-- Closeouts whose photos are prepared and not yet in Drive. A closeout is
-- handed out once more after it is submitted, so the job card picks up the
-- confirmed dates and the story; photos already in Drive are not copied
-- again. Three tries, twenty minutes apart, then it waits for a person.
create function public.claim_job_closeout_drive_export(p_limit integer default 2)
returns setof public.job_closeouts
language sql security definer set search_path = '' as $$
  update public.job_closeouts as c set
    drive_attempts = c.drive_attempts + 1,
    drive_claimed_until = clock_timestamp() + interval '20 minutes',
    drive_error = null
  where c.id in (
    select pending.id
    from public.job_closeouts as pending
    join public.job_closeout_settings as s
      on s.company_id = pending.company_id and s.drive_parent_folder_id is not null
    where pending.photos_status = 'ready'
      and (pending.drive_exported_at is null
        or (pending.submitted_at is not null and pending.drive_exported_at < pending.submitted_at))
      and pending.drive_attempts < 3
      and (pending.drive_claimed_until is null or pending.drive_claimed_until < clock_timestamp())
    order by pending.created_at
    limit greatest(1, least(coalesce(p_limit, 2), 10))
    for update of pending skip locked
  )
  returning c.*
$$;

revoke all on function public.claim_job_closeout_drive_export(integer) from public, anon, authenticated;
grant execute on function public.claim_job_closeout_drive_export(integer) to service_role;
