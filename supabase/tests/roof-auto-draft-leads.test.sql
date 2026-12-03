begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.companies(id, name) values
  ('99000000-0000-4000-8000-00000000000a', 'Lead Review Company A'),
  ('99000000-0000-4000-8000-00000000000b', 'Lead Review Company B');

insert into auth.users(id, email) values
  ('99000000-0000-4000-8000-000000000101', 'manager@leadreview.test'),
  ('99000000-0000-4000-8000-000000000102', 'employee@leadreview.test'),
  ('99000000-0000-4000-8000-000000000103', 'outsider@leadreview.test');
insert into public.admin_profiles(id, company_id, display_name) values
  ('99000000-0000-4000-8000-000000000101', '99000000-0000-4000-8000-00000000000a', 'Manager A'),
  ('99000000-0000-4000-8000-000000000102', '99000000-0000-4000-8000-00000000000a', 'Employee A'),
  ('99000000-0000-4000-8000-000000000103', '99000000-0000-4000-8000-00000000000b', 'Manager B');
insert into public.company_memberships(user_id, company_id, role) values
  ('99000000-0000-4000-8000-000000000101', '99000000-0000-4000-8000-00000000000a', 'manager'),
  ('99000000-0000-4000-8000-000000000102', '99000000-0000-4000-8000-00000000000a', 'employee'),
  ('99000000-0000-4000-8000-000000000103', '99000000-0000-4000-8000-00000000000b', 'manager')
on conflict (user_id, company_id) do update set role = excluded.role, is_active = true;

insert into public.leadconduit_events(
  id, company_id, event_id, flow_id, lead_id, event_type, occurred_at, raw_payload,
  lead_name, submitted_phone, submitted_email, submitted_address, phone_normalized, email_normalized,
  source_name, is_test, ingestion_channels, first_observed_at, webhook_received_at, processing_status
) values
  ('99000000-0000-4000-8000-0000000e0001', '99000000-0000-4000-8000-00000000000a', 'lr1', 'flow', 'lead-new',
   'checkpoint_intake', now() - interval '1 hour', '{}', 'Dana Example', '(609) 555-0101', 'dana@example.com',
   '1 Main St, Haddon Township, NJ 08108', '+16095550101', 'dana@example.com', 'Modernize', false,
   array['webhook'], now(), now(), 'not_applicable'),
  ('99000000-0000-4000-8000-0000000e0002', '99000000-0000-4000-8000-00000000000a', 'lr2', 'flow', 'lead-known',
   'checkpoint_intake', now() - interval '1 hour', '{}', 'Sam Known', '609-555-0102', 'sam@example.com',
   '2 Main St, Haddon Township, NJ 08108', '+16095550102', 'sam@example.com', 'Modernize', false,
   array['webhook'], now(), now(), 'not_applicable'),
  ('99000000-0000-4000-8000-0000000e0003', '99000000-0000-4000-8000-00000000000a', 'lr3', 'flow', 'lead-redacted',
   'checkpoint_intake', now() - interval '40 days', '{}', null, null, null,
   null, null, null, 'Modernize', false,
   array['webhook'], now(), now(), 'not_applicable');

-- Sam is already a Rake lead with the same phone.
insert into public.leads(id, company_id, name, phone, email, submitted_address, service_requested, source_system, phone_e164)
values ('99000000-0000-4000-8000-0000000a0001', '99000000-0000-4000-8000-00000000000a', 'Sam Known',
        '609-555-0102', 'sam@example.com', '2 Main St', 'roofing', 'all-season-website', '+16095550102');

insert into public.roof_measurements(id, company_id, origin, engine, address, latitude, longitude, drawing, total_sloped_sqft, squares)
values
  ('99000000-0000-4000-8000-0000000f0001', '99000000-0000-4000-8000-00000000000a', 'auto', 'solar', '1 Main St', 39.9, -75.05, '{"version":1,"planes":[]}', 1500, 15),
  ('99000000-0000-4000-8000-0000000f0002', '99000000-0000-4000-8000-00000000000a', 'auto', 'solar', '2 Main St', 39.9, -75.05, '{"version":1,"planes":[]}', 1500, 15),
  ('99000000-0000-4000-8000-0000000f0003', '99000000-0000-4000-8000-00000000000a', 'auto', 'solar', '3 Main St', 39.9, -75.05, '{"version":1,"planes":[]}', 1500, 15);

insert into public.roof_auto_drafts(id, company_id, source, source_lead_id, leadconduit_event_id, status, roof_measurement_id)
values
  ('99000000-0000-4000-8000-0000000d0001', '99000000-0000-4000-8000-00000000000a', 'leadconduit', 'lead-new',
   '99000000-0000-4000-8000-0000000e0001', 'drafted', '99000000-0000-4000-8000-0000000f0001'),
  ('99000000-0000-4000-8000-0000000d0002', '99000000-0000-4000-8000-00000000000a', 'leadconduit', 'lead-known',
   '99000000-0000-4000-8000-0000000e0002', 'drafted', '99000000-0000-4000-8000-0000000f0002'),
  ('99000000-0000-4000-8000-0000000d0003', '99000000-0000-4000-8000-00000000000a', 'leadconduit', 'lead-redacted',
   '99000000-0000-4000-8000-0000000e0003', 'drafted', '99000000-0000-4000-8000-0000000f0003');

select ok(not has_function_privilege('anon', 'public.accept_roof_auto_draft_lead(uuid)', 'EXECUTE'), 'signed-out callers cannot accept leads');

-- An employee cannot accept.
select set_config('request.jwt.claims', '{"sub":"99000000-0000-4000-8000-000000000102","role":"authenticated"}', true);
set local role authenticated;
select throws_ok(
  $$select public.accept_roof_auto_draft_lead('99000000-0000-4000-8000-0000000d0001')$$,
  '42501', null, 'an employee cannot accept a lead'
);
reset role;

-- Another company's manager cannot see the draft.
select set_config('request.jwt.claims', '{"sub":"99000000-0000-4000-8000-000000000103","role":"authenticated"}', true);
set local role authenticated;
select throws_ok(
  $$select public.accept_roof_auto_draft_lead('99000000-0000-4000-8000-0000000d0001')$$,
  'P0002', null, 'another company cannot accept the lead'
);
reset role;

create temporary table accepted(lead_id uuid);
grant all on accepted to authenticated;
select set_config('request.jwt.claims', '{"sub":"99000000-0000-4000-8000-000000000101","role":"authenticated"}', true);
set local role authenticated;
insert into accepted select public.accept_roof_auto_draft_lead('99000000-0000-4000-8000-0000000d0001');
reset role;

select is(
  (select name || '/' || phone_e164 || '/' || source_system || '/' || external_lead_id || '/' || stage::text
   from public.leads where id = (select lead_id from accepted)),
  'Dana Example/+16095550101/leadconduit/lead-new/new',
  'accepting creates a new Rake lead from the intake'
);
select is(
  (select accepted_by from public.roof_auto_drafts where id = '99000000-0000-4000-8000-0000000d0001'),
  '99000000-0000-4000-8000-000000000101'::uuid,
  'the draft records who accepted it'
);

set local role authenticated;
select is(
  public.accept_roof_auto_draft_lead('99000000-0000-4000-8000-0000000d0001'),
  (select lead_id from accepted),
  'accepting twice returns the same lead'
);
select is(
  public.accept_roof_auto_draft_lead('99000000-0000-4000-8000-0000000d0002'),
  '99000000-0000-4000-8000-0000000a0001'::uuid,
  'a phone already in Rake is linked, not duplicated'
);
select throws_ok(
  $$select public.accept_roof_auto_draft_lead('99000000-0000-4000-8000-0000000d0003')$$,
  '22023', null, 'a lead whose contact details were redacted cannot be accepted'
);
reset role;

select is(
  (select count(*)::integer from public.leads where company_id = '99000000-0000-4000-8000-00000000000a'),
  2,
  'only one new lead was created'
);

-- Retention keeps accepted drafts and removes unaccepted, unreviewed ones.
update public.leadconduit_events set submitted_address = null
where company_id = '99000000-0000-4000-8000-00000000000a';
select is(public.purge_roof_auto_drafts('99000000-0000-4000-8000-00000000000a'), 1, 'only the unaccepted draft is purged');
select is(
  (select count(*)::integer from public.roof_measurements
   where id in ('99000000-0000-4000-8000-0000000f0001', '99000000-0000-4000-8000-0000000f0002')),
  2,
  'accepted leads keep their roofs'
);

select * from finish();
rollback;
