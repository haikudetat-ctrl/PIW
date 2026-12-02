begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.companies(id, name) values
  ('98000000-0000-4000-8000-00000000000a', 'Auto Draft Company A'),
  ('98000000-0000-4000-8000-00000000000b', 'Auto Draft Company B');

insert into auth.users(id, email) values
  ('98000000-0000-4000-8000-000000000101', 'admin@autodraft.test'),
  ('98000000-0000-4000-8000-000000000102', 'outsider@autodraft.test');
insert into public.admin_profiles(id, company_id, display_name) values
  ('98000000-0000-4000-8000-000000000101', '98000000-0000-4000-8000-00000000000a', 'Admin A'),
  ('98000000-0000-4000-8000-000000000102', '98000000-0000-4000-8000-00000000000b', 'Admin B');

insert into public.leadconduit_events(
  company_id, event_id, flow_id, lead_id, event_type, occurred_at, raw_payload,
  lead_name, submitted_address, source_name, is_test,
  ingestion_channels, first_observed_at, webhook_received_at, processing_status
)
select
  '98000000-0000-4000-8000-00000000000a', fixture.event_id, 'flow', fixture.lead_id,
  fixture.event_type, now() - fixture.age, '{}'::jsonb,
  'Person', fixture.address, 'Source A', fixture.is_test,
  array['webhook'], now() - fixture.age, now() - fixture.age, 'not_applicable'
from (values
  ('ad1', 'lead-new', 'checkpoint_intake', interval '1 hour', '1 Main St, Haddon Township, NJ 08108', false),
  ('ad2', 'lead-new', 'checkpoint_intake', interval '50 minutes', '1 Main St, Haddon Township, NJ 08108', false),
  ('ad3', 'lead-test', 'checkpoint_intake', interval '1 hour', '2 Main St, Haddon Township, NJ 08108', true),
  ('ad4', 'lead-noaddr', 'checkpoint_intake', interval '1 hour', null, false),
  ('ad5', 'lead-old', 'checkpoint_intake', interval '20 days', '3 Main St, Haddon Township, NJ 08108', false),
  ('ad6', 'lead-second', 'checkpoint_intake', interval '30 minutes', '4 Main St, Haddon Township, NJ 08108', false),
  ('ad7', 'lead-new', 'checkpoint_delivered', interval '40 minutes', null, false)
) as fixture(event_id, lead_id, event_type, age, address, is_test);

select has_table('public', 'roof_auto_drafts', 'auto drafts have a queue table');
select ok(not has_function_privilege('authenticated', 'public.claim_roof_auto_drafts(uuid,integer,integer)', 'EXECUTE'), 'members cannot claim drafts');
select ok(not has_function_privilege('authenticated', 'public.settle_roof_auto_draft(uuid,text,text,text,interval,jsonb)', 'EXECUTE'), 'members cannot write auto drafts');

select is(
  public.enqueue_leadconduit_roof_auto_drafts('98000000-0000-4000-8000-00000000000a', now() - interval '2 days'),
  2,
  'one queue row per real lead with an address since the start time'
);
select is(
  public.enqueue_leadconduit_roof_auto_drafts('98000000-0000-4000-8000-00000000000a', now() - interval '2 days'),
  0,
  'enqueueing again adds nothing'
);
select is(
  (select count(*)::integer from public.roof_auto_drafts where source_lead_id in ('lead-test', 'lead-noaddr', 'lead-old')),
  0,
  'test leads, leads without an address and leads before the start time are left out'
);

-- Daily cap of one: only one fresh draft is claimed.
create temporary table first_claim as
  select * from public.claim_roof_auto_drafts('98000000-0000-4000-8000-00000000000a', 10, 1);
select is((select count(*)::integer from first_claim), 1, 'the daily cap limits new drafts');
select is((select address from first_claim), '1 Main St, Haddon Township, NJ 08108', 'the claim carries the intake address');
select is(
  (select count(*)::integer from public.claim_roof_auto_drafts('98000000-0000-4000-8000-00000000000a', 10, 1)),
  0,
  'nothing more is claimed once the cap is used'
);

-- A retry goes back in the queue and is not held by the daily cap.
select is(
  public.settle_roof_auto_draft((select id from first_claim), 'queued', 'solar', 'provider_error', interval '0 seconds'),
  null::uuid,
  'a transient failure is queued for retry'
);
select is(
  (select count(*)::integer from public.claim_roof_auto_drafts('98000000-0000-4000-8000-00000000000a', 10, 1)),
  1,
  'retries are claimed even after the daily cap'
);

create temporary table drafted as select public.settle_roof_auto_draft(
  (select id from first_claim), 'drafted', 'solar', null, null,
  jsonb_build_object(
    'address', '1 Main St, Haddon Township, NJ 08108, USA', 'latitude', 39.9, 'longitude', -75.05,
    'solarBuildingName', 'buildings/abc', 'solarImageryDate', '2024-05-01',
    'solarResponse', jsonb_build_object('name', 'buildings/abc'),
    'drawing', jsonb_build_object('version', 1, 'planes', '[]'::jsonb, 'overrides', '{}'::jsonb, 'pairModes', '{}'::jsonb),
    'wastePercent', 10, 'totalSlopedSqft', 1533.174, 'squares', 15.33174, 'predominantPitchRise', 6,
    'lengthsFt', jsonb_build_object('ridge', 30), 'reviewFlags', jsonb_build_array('Check the garage.')
  )
) as measurement_id;
select is(
  (select origin || '/' || engine || '/' || coalesce(reviewed_at::text, 'unreviewed') from public.roof_measurements where id = (select measurement_id from drafted)),
  'auto/solar/unreviewed',
  'the drawing is saved as an unreviewed auto draft'
);
select is(
  (select company_id from public.roof_measurements where id = (select measurement_id from drafted)),
  '98000000-0000-4000-8000-00000000000a'::uuid,
  'the draft lands in the lead''s company'
);
select is(
  (select status from public.roof_auto_drafts where id = (select id from first_claim)),
  'drafted',
  'the queue row is settled'
);

-- People: cannot create auto drafts; saving one marks it reviewed.
grant select on drafted to authenticated;
select set_config('request.jwt.claims', '{"sub":"98000000-0000-4000-8000-000000000102","role":"authenticated"}', true);
set local role authenticated;
select is(
  (select count(*)::integer from public.roof_measurements where origin = 'auto'),
  0,
  'another company cannot see the draft'
);
reset role;

select set_config('request.jwt.claims', '{"sub":"98000000-0000-4000-8000-000000000101","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::integer from public.roof_auto_drafts), 2, 'members see their company''s queue');
insert into public.roof_measurements(address, latitude, longitude, drawing, total_sloped_sqft, squares, origin, reviewed_at)
values ('9 Staff Rd', 39.9, -75.05, '{"version":1,"planes":[]}', 100, 1, 'auto', now());
select is(
  (select origin || '/' || coalesce(reviewed_at::text, 'none') from public.roof_measurements where address = '9 Staff Rd'),
  'staff/none',
  'a person cannot save a drawing as an auto draft'
);
update public.roof_measurements set squares = 15.5, origin = 'staff' where id = (select measurement_id from drafted);
select is(
  (select origin from public.roof_measurements where id = (select measurement_id from drafted)),
  'auto',
  'the origin cannot be changed'
);
select is(
  (select reviewed_by from public.roof_measurements where id = (select measurement_id from drafted)),
  '98000000-0000-4000-8000-000000000101'::uuid,
  'saving an auto draft marks it reviewed by that person'
);
reset role;

-- Retention: once the intake address is redacted, an unreviewed draft goes.
create temporary table second_claim as
  select * from public.claim_roof_auto_drafts('98000000-0000-4000-8000-00000000000a', 10, 10);
create temporary table second_drafted as select public.settle_roof_auto_draft(
  (select id from second_claim), 'drafted', 'solar', null, null,
  jsonb_build_object(
    'address', '4 Main St', 'latitude', 39.9, 'longitude', -75.05,
    'drawing', jsonb_build_object('version', 1, 'planes', '[]'::jsonb, 'overrides', '{}'::jsonb, 'pairModes', '{}'::jsonb),
    'wastePercent', 10, 'totalSlopedSqft', 100, 'squares', 1
  )
) as measurement_id;
update public.leadconduit_events set submitted_address = null
where company_id = '98000000-0000-4000-8000-00000000000a' and lead_id in ('lead-second', 'lead-new');
select is(public.purge_roof_auto_drafts('98000000-0000-4000-8000-00000000000a'), 1, 'one unreviewed draft is purged');
select is(
  (select count(*)::integer from public.roof_measurements where id = (select measurement_id from second_drafted)),
  0,
  'the unreviewed drawing is deleted'
);
select is(
  (select count(*)::integer from public.roof_measurements where id = (select measurement_id from drafted)),
  1,
  'a reviewed drawing stays'
);

select * from finish();
rollback;
