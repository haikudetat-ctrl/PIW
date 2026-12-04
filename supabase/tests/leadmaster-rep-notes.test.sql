begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.companies(id, name) values
  ('9b000000-0000-4000-8000-00000000000a', 'LeadMaster Notes Company');

insert into public.leadmaster_records(
  company_id, record_id, record_kind, entered_at, phone_normalized, raw_payload,
  stage, disposition, lead_source, rep_notes, source, ingested_at
) values (
  '9b000000-0000-4000-8000-00000000000a', '761598', 'lead', '2026-12-01T15:00:00Z', '+16095550101', '{}',
  'LEAD', 'Lead', 'Modernize', 'Left voicemail', 'csv_export', '2026-12-04T16:00:00Z'
);

-- A later sync from a view with notes and status but no lead source.
update public.leadmaster_records set
  disposition = 'Appt Set', rep_notes = 'Set for Tuesday 4 PM', lead_source = null,
  ingested_at = '2026-12-05T16:00:00Z'
where company_id = '9b000000-0000-4000-8000-00000000000a' and record_id = '761598';

select results_eq(
  $$select field, old_value, new_value from public.leadmaster_record_events
    where company_id = '9b000000-0000-4000-8000-00000000000a' and event = 'changed' order by field$$,
  $$values ('disposition'::text, 'Lead'::text, 'Appt Set'::text),
           ('rep_notes', 'Left voicemail', 'Set for Tuesday 4 PM')$$,
  'a new rep note and status are logged; a missing lead source is not'
);

select is(
  (select lead_source from public.leadmaster_records
    where company_id = '9b000000-0000-4000-8000-00000000000a' and record_id = '761598'),
  'Modernize',
  'lead source missing from a later download keeps the known value'
);

select * from finish();
rollback;
