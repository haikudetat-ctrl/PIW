/**
 * All Season lead sheet sync (Google Apps Script, bound to the sheet).
 *
 * Every 15 minutes:
 *   1. Pulls All Season's leads from PIW (website, roofing quote site, and
 *      Meta instant form leads once PIW imports them) and upserts them by
 *      Lead key. Existing rows get their Status refreshed; Team notes is
 *      never touched.
 *   2. Until PIW has Meta Leads Access, reads the "[2Stack Meta Lead]" alert
 *      emails in this Google account's Gmail (last 3 days) and adds any Meta
 *      lead that is not in the sheet yet.
 * The last three columns (Team notes, Team status, Team status date) are for
 * people: the sync never writes them, and the sort keeps them with their row.
 *
 * Setup (once): Extensions > Apps Script, paste this file, then
 *   Project Settings > Script properties:
 *     PIW_BASE_URL        https://rake.2-stack.com (no trailing slash)
 *     PIW_EXPORT_TOKEN    same value as ALL_SEASON_LEAD_EXPORT_TOKEN in Vercel
 *   Run setup() once and approve the permissions it asks for.
 * Failures email the script owner automatically (Apps Script trigger mail).
 */

const SHEET_NAME = 'Leads';
const META_ALERT_QUERY = 'subject:"2Stack Meta Lead" from:admin@2stacksystems.com newer_than:3d';
const HEADER = [
  'Received (ET)', 'Source', 'Name', 'Phone', 'Email', 'Property address', 'Service',
  'Own / rent', 'Status', 'Ad / campaign', 'Form or entry point', 'Lead key',
  'Row came from', 'Same phone also in', 'Team notes', 'Team status', 'Team status date',
];
const COL = Object.fromEntries(HEADER.map((name, index) => [name, index]));
const SYNCED_COLUMNS = COL['Same phone also in']; // the sync owns only the columns before this
// Values that mean "not known here". They never replace a real value someone
// filled in, such as an own/rent answer imported from a Meta export.
const PLACEHOLDERS = new Set(['', 'In Meta only (not in alert)', 'Not tracked yet', 'Not answered']);

function setup() {
  ScriptApp.getProjectTriggers()
    .filter((trigger) => trigger.getHandlerFunction() === 'syncLeads')
    .forEach((trigger) => ScriptApp.deleteTrigger(trigger));
  ScriptApp.newTrigger('syncLeads').timeBased().everyMinutes(15).create();
  syncLeads();
}

function syncLeads() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30 * 1000)) return;
  try {
    const sheet = SpreadsheetApp.getActive().getSheetByName(SHEET_NAME);
    const header = sheet.getRange(1, 1, 1, HEADER.length).getValues()[0];
    if (header.join('|') !== HEADER.join('|')) {
      throw new Error('Leads header changed; the sync stopped so it does not write into the wrong columns.');
    }
    const lastRow = sheet.getLastRow();
    const existing = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, HEADER.length).getValues() : [];
    const rowByKey = new Map(existing.map((row, index) => [String(row[COL['Lead key']]), index]));

    // Each source is read on its own, so one failing still lets the other land.
    const failures = [];
    const incoming = [];
    for (const read of [pullPiwLeads, readMetaAlertEmails]) {
      try {
        incoming.push(...read());
      } catch (error) {
        failures.push(`${read.name}: ${error.message}`);
      }
    }
    const appended = [];
    let changed = false;
    for (const lead of incoming) {
      const index = rowByKey.has(lead.key) ? rowByKey.get(lead.key) : undefined;
      if (index === undefined) {
        const row = toRow(lead);
        rowByKey.set(lead.key, existing.length + appended.length);
        appended.push(row);
        continue;
      }
      const current = existing[index];
      // An alert-email row never overwrites a PIW row for the same Meta lead.
      if (lead.origin.startsWith('Meta alert email') && current[COL['Row came from']] === 'PIW leads table') continue;
      const next = toRow(lead);
      for (let c = 0; c < SYNCED_COLUMNS; c += 1) {
        if (c === COL['Received (ET)']) continue;
        if (PLACEHOLDERS.has(String(next[c])) && !PLACEHOLDERS.has(String(current[c]))) continue;
        if (String(current[c]) !== String(next[c])) {
          current[c] = next[c];
          changed = true;
        }
      }
    }
    if (changed) sheet.getRange(2, 1, existing.length, SYNCED_COLUMNS).setValues(existing.map((r) => r.slice(0, SYNCED_COLUMNS)));
    if (appended.length) sheet.getRange(lastRow + 1, 1, appended.length, HEADER.length).setValues(appended);
    if (changed || appended.length) {
      refreshSamePhone(sheet);
      sheet.getRange(2, 1, sheet.getLastRow() - 1, HEADER.length).sort({ column: 1, ascending: false });
    }
    // Throwing after the writes makes Apps Script email the owner about the failure.
    if (failures.length) throw new Error(`Lead sync partly failed. ${failures.join(' | ')}`);
    PropertiesService.getScriptProperties().setProperty('LAST_SYNC_OK', new Date().toISOString());
  } finally {
    lock.releaseLock();
  }
}

function pullPiwLeads() {
  const props = PropertiesService.getScriptProperties();
  const base = props.getProperty('PIW_BASE_URL');
  const token = props.getProperty('PIW_EXPORT_TOKEN');
  if (!base || !token) throw new Error('Set PIW_BASE_URL and PIW_EXPORT_TOKEN in Script properties.');
  // The whole list every run (a few hundred rows): stage changes come through
  // and upserts make repeats harmless.
  const response = UrlFetchApp.fetch(`${base}/api/integrations/all-season/lead-export`, {
    headers: { Authorization: `Bearer ${token}` },
    muteHttpExceptions: true,
  });
  if (response.getResponseCode() !== 200) {
    throw new Error(`PIW lead export answered ${response.getResponseCode()}`);
  }
  return JSON.parse(response.getContentText()).leads
    .filter((lead) => !looksInternal(lead.email, lead.phone))
    .map(fromPiw)
    .filter(Boolean);
}

function fromPiw(lead) {
  const source = {
    'all-season-website': 'allseasonsolar.net',
    'canonical-roof-assessment': 'Roofing quote site',
    'meta-instant-form': 'Meta lead form',
  }[lead.source_system];
  if (!source) return null;
  const isMeta = source === 'Meta lead form';
  const ad = lead.utm_source === 'meta'
    ? `Meta ad${lead.utm_campaign ? ` (${lead.utm_campaign})` : ''}`
    : isMeta ? `Meta ad${lead.campaign ? ` (${lead.campaign})` : ''}` : (lead.utm_source || '');
  return {
    key: isMeta && lead.meta_lead_id ? `meta:${lead.meta_lead_id}` : `piw:${lead.id}`,
    received: new Date(lead.received_at),
    source,
    name: lead.name,
    phone: lead.phone || '',
    email: lead.email || '',
    address: lead.address || '',
    service: lead.service_requested || '',
    ownRent: isMeta ? (lead.ownership ? capitalize(lead.ownership) : 'Not answered') : 'Not asked on this form',
    status: String(lead.stage || '').replace(/_/g, ' '),
    ad,
    form: isMeta ? 'Own/Rent AC Expressway' : (lead.original_lead_source || ''),
    origin: 'PIW leads table',
  };
}

function readMetaAlertEmails() {
  const leads = [];
  for (const thread of GmailApp.search(META_ALERT_QUERY, 0, 100)) {
    for (const message of thread.getMessages()) {
      if (!/^\[2Stack Meta Lead\]/.test(message.getSubject())) continue;
      const body = message.getPlainBody();
      const field = (name) => {
        const match = body.match(new RegExp(`^${name}:[ \\t]*(.*)$`, 'mi'));
        return match ? match[1].trim() : '';
      };
      const leadId = field('Lead ID');
      const received = field('Date Received');
      leads.push({
        key: leadId ? `meta:${leadId}` : `meta-email:${message.getId()}`,
        received: received ? new Date(received.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : message.getDate(),
        source: 'Meta lead form',
        name: field('Name'),
        phone: field('Phone'),
        email: field('Email'),
        address: field('Property Address'),
        service: '',
        ownRent: 'In Meta only (not in alert)',
        status: 'Not tracked yet',
        ad: `Meta ad${field('Campaign') ? ` (${field('Campaign')})` : ''}`,
        form: field('Form'),
        origin: 'Meta alert email (Zapier)',
      });
    }
  }
  return leads;
}

function toRow(lead) {
  return [
    lead.received, lead.source, lead.name, lead.phone, lead.email, lead.address, lead.service,
    lead.ownRent, lead.status, lead.ad, lead.form, lead.key, lead.origin, '', '', '', '',
  ];
}

function refreshSamePhone(sheet) {
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, HEADER.length).getValues();
  const byPhone = new Map();
  rows.forEach((row, index) => {
    const phone = String(row[COL.Phone]).replace(/\D/g, '').slice(-10);
    if (!phone) return;
    if (!byPhone.has(phone)) byPhone.set(phone, []);
    byPhone.get(phone).push(index);
  });
  const values = rows.map((row, index) => {
    const phone = String(row[COL.Phone]).replace(/\D/g, '').slice(-10);
    const others = (byPhone.get(phone) || []).filter((other) => other !== index);
    return [others.map((other) => `${rows[other][COL.Source]} ${formatDay(rows[other][COL['Received (ET)']])}`).join('; ')];
  });
  sheet.getRange(2, COL['Same phone also in'] + 1, values.length, 1).setValues(values);
}

// Internal test submissions (2Stack staff, 555 numbers) stay out of the sheet.
function looksInternal(email, phone) {
  return /@(2stacksystems\.com|2-stack\.com|test\.com)$/i.test(email || '')
    || /^\+1\d{3}555/.test(phone || '');
}

function formatDay(value) {
  return value instanceof Date ? Utilities.formatDate(value, 'America/New_York', 'yyyy-MM-dd') : String(value).slice(0, 10);
}

function capitalize(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
