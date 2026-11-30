begin;

create extension if not exists pgtap with schema extensions;

select plan(14);

select is(
  (select bool_and(relrowsecurity) from pg_class
   where oid in ('public.meta_instant_form_leads'::regclass, 'public.meta_crm_event_deliveries'::regclass)),
  true, 'both tables use RLS'
);
select is(has_table_privilege('anon', 'public.meta_instant_form_leads', 'select'), false,
  'anon cannot read Meta form leads');
select is(has_function_privilege('authenticated',
  'public.claim_meta_crm_event_deliveries(integer, timestamptz)', 'execute'), false,
  'signed-in users cannot claim outcome deliveries');

insert into public.companies(id, name) values
  ('94000000-0000-4000-8000-000000000001', 'Meta Form Test Company');

-- An owner with full contact details becomes a PIW lead.
select is(
  (select is_new from public.import_meta_instant_form_lead(
    '94000000-0000-4000-8000-000000000001', '19051040206636517', '123456', null, '2', 'Ad',
    '3', 'Set', '4', 'AC Expressway', 'fb', false, now() - interval '10 days',
    '[{"name":"do_you_own_or_rent_your_home?","values":["Own"]}]', 'owner',
    'Ann Owner', '+16095551234', '+16095551234', 'ann@example.com', 'ann@example.com',
    '1 Main St, Toms River, NJ 08757', '08757', 'NJ')),
  true, 'first import is new'
);
select is(
  (select is_new from public.import_meta_instant_form_lead(
    '94000000-0000-4000-8000-000000000001', '19051040206636517', '123456', null, '2', 'Ad',
    '3', 'Set', '4', 'AC Expressway', 'fb', false, now() - interval '10 days',
    '[{"name":"do_you_own_or_rent_your_home?","values":["Own"]}]', 'owner',
    'Ann Owner', '+16095551234', '+16095551234', 'ann@example.com', 'ann@example.com',
    '1 Main St, Toms River, NJ 08757', '08757', 'NJ')),
  false, 're-import is not new'
);
select is(
  (select count(*)::integer from public.leads
   where company_id = '94000000-0000-4000-8000-000000000001' and source_system = 'meta-instant-form'),
  1, 're-import makes no second PIW lead'
);
select is(
  (select count(*)::integer from public.pipeline_runs
   where company_id = '94000000-0000-4000-8000-000000000001'),
  0, 'import starts no pipeline run, so nothing downstream fires'
);

-- A renter without an email is kept for Meta but makes no PIW lead.
select is(
  (select lead_id from public.import_meta_instant_form_lead(
    '94000000-0000-4000-8000-000000000001', '19051040206636518', '123456', null, null, null,
    null, null, null, 'AC Expressway', null, null, now() - interval '2 days', '[]', 'renter',
    'Rita Renter', '+16095550000', '+16095550000', null, null, null, null, null)),
  null, 'a lead without an email is stored without a PIW lead'
);

select throws_ok(
  $$select * from public.import_meta_instant_form_lead(
    '94000000-0000-4000-8000-000000000001', '19051040206636519', '123456', null, null, null,
    null, null, null, null, null, null, now(), '[]', 'maybe',
    null, null, null, null, null, null, null, null)$$,
  'P0001', 'Invalid ownership', 'ownership must be owner, renter or unknown'
);

-- Ann signs a contract in JobNimbus.
insert into public.jn_contacts(company_id, jnid, first_name, last_name, email_normalized, phone_normalized, zip, state_text, jn_created_at)
values ('94000000-0000-4000-8000-000000000001', 'contact-1', 'Ann', 'Owner', 'ann@example.com', '+16095551234', '08757', 'NJ', now() - interval '9 days');
insert into public.jn_jobs(company_id, jnid, status_name, status_changed_at, primary_contact_jnid, estimate_total, approved_total, jn_created_at)
values ('94000000-0000-4000-8000-000000000001', 'job-1', 'Signed Contract', now() - interval '1 day', 'contact-1', 15000, 18000, now() - interval '9 days');

select is(public.queue_meta_crm_outcomes('94000000-0000-4000-8000-000000000001', now()), 5,
  'homeowner, renter and the sold tiers (appointment, quoted, sold) are queued');
select is(public.queue_meta_crm_outcomes('94000000-0000-4000-8000-000000000001', now()), 0,
  'queueing again adds nothing');
select is(
  (select value from public.meta_crm_event_deliveries where stage = 'Sold'),
  18000.00::numeric, 'Sold carries the approved total'
);

select is(
  (select count(*)::integer from public.claim_meta_crm_event_deliveries(10, now())),
  5, 'claim returns every pending outcome'
);

select is(
  (select lookalike_value from public.meta_seed_audience_rows(
    '94000000-0000-4000-8000-000000000001', 36, 500, null, 1000)),
  18000::numeric, 'seed list values a signed customer by the job'
);

select * from finish();
rollback;
