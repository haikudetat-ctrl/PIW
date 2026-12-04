begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.companies(id, name) values
  ('9a000000-0000-4000-8000-00000000000a', 'LeadMaster Events Company A'),
  ('9a000000-0000-4000-8000-00000000000b', 'LeadMaster Events Company B');

insert into auth.users(id, email) values
  ('9a000000-0000-4000-8000-000000000101', 'manager@lmevents.test'),
  ('9a000000-0000-4000-8000-000000000103', 'outsider@lmevents.test');
insert into public.admin_profiles(id, company_id, display_name) values
  ('9a000000-0000-4000-8000-000000000101', '9a000000-0000-4000-8000-00000000000a', 'Manager A'),
  ('9a000000-0000-4000-8000-000000000103', '9a000000-0000-4000-8000-00000000000b', 'Manager B');
insert into public.company_memberships(user_id, company_id, role) values
  ('9a000000-0000-4000-8000-000000000101', '9a000000-0000-4000-8000-00000000000a', 'manager'),
  ('9a000000-0000-4000-8000-000000000103', '9a000000-0000-4000-8000-00000000000b', 'manager')
on conflict (user_id, company_id) do update set role = excluded.role, is_active = true;

-- First sync: the record is new.
insert into public.leadmaster_records(
  company_id, record_id, record_kind, entered_at, phone_normalized, raw_payload,
  stage, sales_rep, campaign, disposition, call_attempts, source, ingested_at
) values (
  '9a000000-0000-4000-8000-00000000000a', '761598', 'lead', '2026-12-01T15:00:00Z', '+16095550101', '{}',
  'LEAD', '', 'EBC1', 'New', 0, 'csv_export', '2026-12-04T16:00:00Z'
);

select results_eq(
  $$select event, field, new_value from public.leadmaster_record_events
    where company_id = '9a000000-0000-4000-8000-00000000000a' order by observed_at, field$$,
  $$values ('first_seen'::text, 'record'::text, 'LEAD'::text)$$,
  'a new LeadMaster record is logged as first seen with its stage'
);

-- Second sync: rep assigned, stage moved, two call attempts; this download has no campaign column.
update public.leadmaster_records set
  stage = 'OPPORTUNITY', sales_rep = 'Rep One', campaign = null, disposition = null,
  call_attempts = 2, ingested_at = '2026-12-05T16:00:00Z'
where company_id = '9a000000-0000-4000-8000-00000000000a' and record_id = '761598';

select results_eq(
  $$select field, old_value, new_value from public.leadmaster_record_events
    where company_id = '9a000000-0000-4000-8000-00000000000a' and event = 'changed' order by field$$,
  $$values ('call_attempts'::text, '0'::text, '2'::text),
           ('sales_rep', '', 'Rep One'),
           ('stage', 'LEAD', 'OPPORTUNITY')$$,
  'a later sync logs each field that changed, with old and new values'
);

select is(
  (select campaign || '/' || disposition from public.leadmaster_records
    where company_id = '9a000000-0000-4000-8000-00000000000a' and record_id = '761598'),
  'EBC1/New',
  'a column missing from a later download keeps the value already known'
);

select is(
  (select count(*)::int from public.leadmaster_record_events
    where field in ('campaign', 'disposition')),
  0,
  'keeping a known value logs no change'
);

-- The same sync again changes nothing.
update public.leadmaster_records set stage = 'OPPORTUNITY', ingested_at = '2026-12-06T16:00:00Z'
where company_id = '9a000000-0000-4000-8000-00000000000a' and record_id = '761598';
select is(
  (select count(*)::int from public.leadmaster_record_events
    where company_id = '9a000000-0000-4000-8000-00000000000a'),
  4,
  'an unchanged sync adds no events'
);

-- Company isolation.
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '9a000000-0000-4000-8000-000000000103', 'role', 'authenticated')::text, true);
select is(
  (select count(*)::int from public.leadmaster_record_events),
  0,
  'another company cannot read the change log'
);
select set_config('request.jwt.claims', json_build_object('sub', '9a000000-0000-4000-8000-000000000101', 'role', 'authenticated')::text, true);
select is(
  (select count(*)::int from public.leadmaster_record_events),
  4,
  'company members read their own change log'
);
select throws_ok(
  $$insert into public.leadmaster_record_events(company_id, record_kind, record_id, event, field, source)
    values ('9a000000-0000-4000-8000-00000000000a', 'lead', 'x', 'changed', 'stage', 'api')$$,
  '42501',
  null,
  'members cannot write the change log directly'
);
reset role;

select * from finish();
rollback;
