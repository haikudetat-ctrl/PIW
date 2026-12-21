begin;

create extension if not exists pgtap with schema extensions;

select plan(17);

select has_table('public', 'booking_agent_settings', 'each company has a booking agent switch');
select has_table('public', 'booking_agent_turns', 'decisions are recorded');
select is(has_table_privilege('anon', 'public.booking_agent_turns', 'select'), false, 'anon cannot read decisions');
select is(has_table_privilege('authenticated', 'public.booking_agent_turns', 'insert'), false, 'members cannot write decisions');
select is(has_table_privilege('authenticated', 'public.booking_agent_settings', 'update'), false, 'members cannot change the mode directly');
select is(has_function_privilege('authenticated', 'public.record_booking_agent_turn(jsonb, text, timestamptz)', 'execute'), false, 'members cannot record turns');

insert into public.companies(id, name) values
  ('97000000-0000-4000-8000-000000000001', 'Agent Company'),
  ('97000000-0000-4000-8000-000000000002', 'Other Agent Company');
insert into auth.users(id, email) values
  ('97000000-0000-4000-8000-000000000101', 'agent-admin@example.com'),
  ('97000000-0000-4000-8000-000000000102', 'other-agent-admin@example.com'),
  ('97000000-0000-4000-8000-000000000103', 'agent-employee@example.com');
insert into public.admin_profiles(id, company_id, display_name) values
  ('97000000-0000-4000-8000-000000000101', '97000000-0000-4000-8000-000000000001', 'Agent Admin'),
  ('97000000-0000-4000-8000-000000000102', '97000000-0000-4000-8000-000000000002', 'Other Admin');
insert into public.company_memberships(user_id, company_id, role, is_active) values
  ('97000000-0000-4000-8000-000000000103', '97000000-0000-4000-8000-000000000001', 'employee', true);
insert into public.properties(id, company_id, canonical_address, resolution_status) values
  ('97000000-0000-4000-8000-000000000011', '97000000-0000-4000-8000-000000000001', '1 Agent St, Galloway, NJ 08205', 'resolved'),
  ('97000000-0000-4000-8000-000000000012', '97000000-0000-4000-8000-000000000002', '2 Agent St, Galloway, NJ 08205', 'resolved');
insert into public.leads(id, company_id, property_id, name, phone, email, submitted_address) values
  ('97000000-0000-4000-8000-000000000021', '97000000-0000-4000-8000-000000000001', '97000000-0000-4000-8000-000000000011',
   'Agent Lead', '+16095550111', 'agent-lead@example.com', '1 Agent St, Galloway, NJ 08205'),
  ('97000000-0000-4000-8000-000000000022', '97000000-0000-4000-8000-000000000002', '97000000-0000-4000-8000-000000000012',
   'Other Lead', '+16095550112', 'other-lead@example.com', '2 Agent St, Galloway, NJ 08205');

insert into public.booking_agent_settings(company_id) values ('97000000-0000-4000-8000-000000000001');
select is((select mode from public.booking_agent_settings where company_id = '97000000-0000-4000-8000-000000000001'), 'off', 'a company starts switched off');

create temporary table agent_turn on commit drop as select jsonb_build_object(
  'company_id', '97000000-0000-4000-8000-000000000001', 'lead_id', '97000000-0000-4000-8000-000000000021',
  'phone_e164', '+16095550111', 'provider_sid', 'SM' || repeat('d', 32), 'mode', 'shadow',
  'reply_disposition', 'shadow', 'reply_key', 'offer', 'reply_body', 'Times: ...',
  'state_before', '{"stage":"idle"}'::jsonb, 'state_after', '{"stage":"offered"}'::jsonb,
  'interpreter_kind', 'rules-v1', 'latency_ms', 3) as turn;
grant select on agent_turn to authenticated;

select throws_ok($$select public.record_booking_agent_turn((select turn from agent_turn))$$, '42501', null, 'nothing is recorded while the company is off');

update public.booking_agent_settings set mode = 'shadow' where company_id = '97000000-0000-4000-8000-000000000001';
select isnt(public.record_booking_agent_turn((select turn from agent_turn)), null, 'a turn is recorded once the company is in shadow');
select is(
  public.record_booking_agent_turn((select turn from agent_turn)),
  (select id from public.booking_agent_turns where provider_sid = 'SM' || repeat('d', 32)),
  'a redelivered message returns the first turn');
select is((select count(*)::int from public.booking_agent_turns), 1, 'a redelivered message is not recorded twice');
select is((select stage from public.booking_agent_sessions where phone_e164 = '+16095550111'), 'offered', 'the conversation state follows the turn');
select throws_ok(
  $$select public.record_booking_agent_turn((select turn from agent_turn) || '{"lead_id":"97000000-0000-4000-8000-000000000022","provider_sid":"SMother"}'::jsonb)$$,
  '42501', null, 'a turn cannot be recorded against another company''s lead');
select throws_ok($$update public.booking_agent_turns set reply_body = 'edited'$$, '42501', null, 'recorded decisions cannot be edited');

select set_config('request.jwt.claims', '{"sub":"97000000-0000-4000-8000-000000000101","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.booking_agent_turns), 1, 'company admins read their company''s decisions');
reset role;

select set_config('request.jwt.claims', '{"sub":"97000000-0000-4000-8000-000000000102","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.booking_agent_turns), 0, 'other companies cannot read the decisions');
reset role;

select set_config('request.jwt.claims', '{"sub":"97000000-0000-4000-8000-000000000103","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.booking_agent_turns), 0, 'employees below manager cannot read decisions');
reset role;

select * from finish();
rollback;
