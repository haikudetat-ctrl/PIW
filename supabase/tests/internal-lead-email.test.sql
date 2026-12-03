begin;

create extension if not exists pgtap with schema extensions;
select plan(7);

insert into public.companies(id, name)
values ('95000000-0000-4000-8000-000000000001', 'Internal lead email test company');

insert into public.leads(
  id, company_id, name, phone, email, submitted_address,
  source_system, service_requested, source_submitted_at, is_test
) values
  ('95000000-0000-4000-8000-000000000201', '95000000-0000-4000-8000-000000000001', 'Website Solar', '+12015550201', 'solar@example.com', '1 Main St, Newark, NJ 07102', 'all-season-website', 'solar', now(), false),
  ('95000000-0000-4000-8000-000000000202', '95000000-0000-4000-8000-000000000001', 'Roof Estimate', '+12015550202', 'estimate@example.com', '2 Main St, Newark, NJ 07102', 'canonical-roof-assessment', 'roofing', now(), false),
  ('95000000-0000-4000-8000-000000000203', '95000000-0000-4000-8000-000000000001', 'Meta Form', '+12015550203', 'form@example.com', '3 Main St, Newark, NJ 07102', 'meta-instant-form', 'roofing', now(), false),
  ('95000000-0000-4000-8000-000000000204', '95000000-0000-4000-8000-000000000001', 'Manual Entry', '+12015550204', 'manual@example.com', '4 Main St, Newark, NJ 07102', 'piw_intake', 'roofing', null, false),
  ('95000000-0000-4000-8000-000000000205', '95000000-0000-4000-8000-000000000001', 'Test Lead', '+12015550205', 'test@example.com', '5 Main St, Newark, NJ 07102', 'all-season-website', 'solar', now(), true),
  ('95000000-0000-4000-8000-000000000206', '95000000-0000-4000-8000-000000000001', 'Backfilled Meta', '+12015550206', 'old@example.com', '6 Main St, Newark, NJ 07102', 'meta-instant-form', 'roofing', now() - interval '30 days', false);

select results_eq(
  $$select lead.name, delivery.source_label, delivery.status
    from public.leads as lead
    join public.lead_distribution_deliveries as delivery
      on delivery.lead_id = lead.id and delivery.destination = 'internal_email'
    where lead.company_id = '95000000-0000-4000-8000-000000000001'
    order by lead.name$$,
  $$values ('Manual Entry', 'Lead', 'pending'),
           ('Meta Form', 'Meta Form', 'pending'),
           ('Roof Estimate', 'Roof Estimate', 'pending'),
           ('Website Solar', 'Web Solar', 'pending')$$,
  'every new real lead queues one Roofing Leads email labelled by its source'
);

select is(
  (select count(*) from public.lead_distribution_deliveries
   where lead_id = '95000000-0000-4000-8000-000000000205'),
  0::bigint, 'test leads are not emailed'
);

select is(
  (select count(*) from public.lead_distribution_deliveries
   where lead_id = '95000000-0000-4000-8000-000000000206'),
  0::bigint, 'leads submitted days before they reach PIW are not emailed'
);

select is(
  (select count(*) from public.lead_distribution_deliveries
   where lead_id = '95000000-0000-4000-8000-000000000202' and destination <> 'internal_email'),
  0::bigint, 'an email-only lead is not routed to LeadConduit'
);

-- A Meta campaign lead keeps one email row whichever trigger writes first.
insert into public.leads(
  id, company_id, name, phone, email, submitted_address,
  source_system, source_submitted_at, utm_source, utm_campaign
) values (
  '95000000-0000-4000-8000-000000000207', '95000000-0000-4000-8000-000000000001',
  'Meta Campaign', '+12015550207', 'campaign@example.com', '7 Main St, Newark, NJ 07102',
  'canonical-roof-assessment', now(), 'facebook', 'AS | Campaign 1'
);
insert into public.pipeline_runs(id, company_id, lead_id, correlation_id, pipeline_version)
values (
  '95000000-0000-4000-8000-000000000407', '95000000-0000-4000-8000-000000000001',
  '95000000-0000-4000-8000-000000000207', '95000000-0000-4000-8000-000000000507', 1
);

select results_eq(
  $$select destination, source_label from public.lead_distribution_deliveries
    where lead_id = '95000000-0000-4000-8000-000000000207' order by destination$$,
  $$values ('activeprospect_existing', 'Meta70'),
           ('activeprospect_secondary', 'Meta70'),
           ('internal_email', 'Meta70')$$,
  'a Meta campaign lead gets one email and both ActiveProspect deliveries'
);

select is(
  (select payload->'data'->>'internalEmailDeliveryId'
   from public.domain_events
   where idempotency_key = 'lead-distribution:95000000-0000-4000-8000-000000000207'),
  (select id::text from public.lead_distribution_deliveries
   where lead_id = '95000000-0000-4000-8000-000000000207' and destination = 'internal_email'),
  'the Meta distribution event points at the existing email delivery'
);

select throws_ok(
  $$insert into public.lead_distribution_deliveries(company_id, lead_id, destination, source_label)
    values ('95000000-0000-4000-8000-000000000001', '95000000-0000-4000-8000-000000000202',
            'activeprospect_existing', 'Roof Estimate')$$,
  '23514', null, 'email-only labels cannot be routed to ActiveProspect'
);

select * from finish();
rollback;
