// "Sync to Rake": bookmarklets a manager clicks while signed in to
// LeadMaster. Each one runs in their own LeadMaster session:
//
//   * a preset ("Sync changes (48 hours)", ...) runs its own search, so it
//     works from any LeadMaster page;
//   * "Sync current search" reads the search results page that is open.
//
// It pages through every result with the same request LeadMaster's own pager
// makes, and hands the rows to Rake's LeadMaster page (opened in their own
// Rake session) with postMessage. Rake imports them with the CSV upload path.
//
// LeadMaster shows a different set of columns per saved "view", and no one
// view has everything Rake reads (Entered and Phone in one, Status in
// another, rep notes in a third). So the bookmarklet reads the results once
// per view that adds a column Rake uses, joins them by record number, and
// puts the person's own view back when it is done, even on an error. Picking
// a view is the only thing it changes in LeadMaster; it never edits, saves or
// deletes a record and adds no credential anywhere. It is the bridge until
// LeadMaster's API key arrives.
//
// The source is plain ES2017 in a string, not a compiled function, so the
// bundler cannot rename or instrument it. __RAKE_URL__ is replaced with the
// Rake page that receives the rows and __PRESET__ with the preset (or null).

export const LEADMASTER_SYNC_MESSAGE = "leadmaster-sync";
export const RAKE_READY_MESSAGE = "rake-leadmaster-ready";
export const LEADMASTER_SYNC_MAX_PAGES = 100;

/** A saved LeadMaster search, as field values on LeadMaster's search form. */
export type LeadMasterSyncPreset = {
  id: string;
  label: string;
  description: string;
  searches: Array<Record<string, string>>;
};

// Field names and values are LeadMaster's own (Search_Form.asp, form "frm").
export const LEADMASTER_SYNC_PRESETS: LeadMasterSyncPreset[] = [
  {
    id: "changes",
    label: "Sync changes (48 hours)",
    description: "Every record updated in the last 48 hours: new reps, stages, statuses and notes. Click it once a day.",
    searches: [{ cboEdited: "last 48 hours" }],
  },
  {
    id: "last-90-days",
    label: "Sync last 90 days",
    description: "Every record entered in the last 90 days. A full refresh, now and then.",
    searches: [{ cboEntered: "last 90" }],
  },
  {
    id: "appointments",
    label: "Sync appointments",
    description: "Records with a call back or appointment in the last 30 or next 30 days.",
    searches: [{ cboEventDate: "last 30" }, { cboEventDate: "next 30" }],
  },
];

export const LEADMASTER_BOOKMARKLET_SOURCE = String.raw`(async function () {
  var RAKE = "__RAKE_URL__";
  var PRESET = __PRESET__;
  var RAKE_ORIGIN = new URL(RAKE).origin;
  var MAX_PAGES = ${LEADMASTER_SYNC_MAX_PAGES};
  var KEEP = ["entered", "company", "state", "contact", "phone", "email", "sales rep", "stages", "stage", "campaign", "workgroup",
    "disposition", "status", "lead status", "last updated", "last update", "number of call attempts", "call attempts",
    "lead source", "sales rep comments/notes", "comments/notes", "notes"];
  function clean(value) { return String(value || "").replace(/\s+/g, " ").trim(); }
  function key(value) { return clean(value).toLowerCase().replace(/[.:]+$/, ""); }
  function resultsDoc() {
    var docs = [document];
    for (var i = 0; i < window.frames.length; i++) { try { docs.push(window.frames[i].document); } catch (e) {} }
    for (var j = 0; j < docs.length; j++) {
      var d = docs[j];
      if (d && d.forms && d.forms.frm && d.querySelector("input[name=lstRECDNO]")) return d;
    }
    return null;
  }
  // The header is the nearest row above the first result that has labels.
  // LeadMaster pads the header with more blank cells on the left (icons) than
  // a result row has, so labels are lined up with result cells from the right.
  function headers(d) {
    var box = d.querySelector("input[name=lstRECDNO]");
    var tr = box && box.closest("tr");
    if (!tr || !tr.parentElement) return null;
    var rows = Array.prototype.slice.call(tr.parentElement.children);
    for (var i = rows.indexOf(tr) - 1; i >= 0; i--) {
      var names = [];
      for (var k = 0; k < rows[i].children.length; k++) names.push(clean(rows[i].children[k].textContent));
      if (names.filter(function (n) { return n; }).length <= 2) continue;
      while (names.length && !names[0]) names.shift();
      var pad = tr.children.length - names.length;
      if (pad < 0) names = names.slice(-pad);
      for (var p = 0; p < pad; p++) names.unshift("");
      return names;
    }
    return null;
  }
  function phoneOf(value) {
    var match = clean(value).match(/\+?1?[\s.-]?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/);
    return match ? match[0] : "";
  }
  function parse(d, names) {
    var out = [];
    var boxes = d.querySelectorAll("input[name=lstRECDNO]");
    for (var i = 0; i < boxes.length; i++) {
      var tr = boxes[i].closest("tr");
      if (!tr) continue;
      var row = { "record id": clean(boxes[i].value) };
      for (var k = 0; k < tr.children.length && k < names.length; k++) {
        var name = key(names[k]);
        if (KEEP.indexOf(name) < 0) continue;
        var value = clean(tr.children[k].textContent);
        if (name === "phone") value = phoneOf(value);
        if (value === "Select Record") value = "";
        row[name] = value;
      }
      if (row["record id"]) out.push(row);
    }
    return out;
  }
  function csv(rows) {
    var cols = ["record id"];
    rows.forEach(function (r) { Object.keys(r).forEach(function (c) { if (cols.indexOf(c) < 0) cols.push(c); }); });
    var quote = function (v) { v = String(v == null ? "" : v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    var lines = [cols.map(quote).join(",")];
    rows.forEach(function (r) { lines.push(cols.map(function (c) { return quote(r[c]); }).join(",")); });
    return lines.join("\n");
  }
  function banner(message) {
    var el = document.getElementById("rake-sync-banner");
    if (!el) {
      el = document.createElement("div");
      el.id = "rake-sync-banner";
      el.style.cssText = "position:fixed;top:12px;right:12px;z-index:2147483647;background:#111;color:#fff;padding:12px 16px;border-radius:8px;font:14px/1.4 sans-serif;max-width:360px";
      document.body.appendChild(el);
    }
    el.textContent = message;
  }
  function entries(form) {
    var out = [];
    new FormData(form).forEach(function (v, k) { if (typeof v === "string") out.push([k, v]); });
    return out;
  }
  function at(path) { return new URL(path, location.href).toString(); }
  async function getDoc(path) {
    var res = await fetch(at(path), { credentials: "include" });
    if (!res.ok) throw new Error("LeadMaster answered " + res.status);
    return new DOMParser().parseFromString(await res.text(), "text/html");
  }
  async function page(search, n) {
    var body = new URLSearchParams(search);
    body.set("searchPage", String(n));
    var res = await fetch(at("search_Engine.asp"), { method: "POST", body: body, credentials: "include" });
    if (!res.ok) throw new Error("LeadMaster answered " + res.status);
    return new DOMParser().parseFromString(await res.text(), "text/html");
  }
  async function presetSearches() {
    var form = (await getDoc("Search_Form.asp")).forms.frm;
    if (!form) throw new Error("LeadMaster's search form didn't load. Are you signed in?");
    return PRESET.searches.map(function (fields) {
      form.reset();
      Object.keys(fields).forEach(function (name) {
        var el = form.elements[name];
        if (!el) throw new Error("LeadMaster's search form has no " + name + " field");
        el.value = fields[name];
      });
      return entries(form);
    });
  }
  async function viewList() {
    try {
      var select = (await getDoc("search_ChangeView.asp")).querySelector("select[name=views]");
      if (!select || !select.options.length) return null;
      return { current: select.value, ids: Array.prototype.map.call(select.options, function (o) { return o.value; }) };
    } catch (e) { return null; }
  }
  async function useView(id) {
    var body = new URLSearchParams({ mode: "submit", ViewID: "", FP: "", bannerSearchID: "", views: id });
    var res = await fetch(at("search_ChangeView.asp"), { method: "POST", body: body, credentials: "include" });
    if (!res.ok) throw new Error("LeadMaster didn't switch views (" + res.status + ")");
  }

  var current = PRESET ? null : resultsDoc();
  if (!PRESET && !current) { alert("Open a LeadMaster search results page first, then click Sync current search again."); return; }
  if (PRESET && !/(^|\.)leadmastercrm\.com$/.test(location.hostname)) { alert("Open LeadMaster first (signed in), then click " + PRESET.label + " again."); return; }
  var win = window.open(RAKE, "rake_leadmaster_sync");
  if (!win) { alert("The browser blocked the Rake window. Allow pop-ups for LeadMaster and click again."); return; }

  var payload = null;
  var ready = false;
  var sent = false;
  function send() {
    if (ready && payload && !sent) { sent = true; win.postMessage(payload, RAKE_ORIGIN); }
  }
  window.addEventListener("message", function (e) {
    if (e.source === win && e.origin === RAKE_ORIGIN && e.data && e.data.type === "${RAKE_READY_MESSAGE}") { ready = true; send(); }
  });

  var views = null;
  var switched = false;
  try {
    banner("Getting ready to read LeadMaster…");
    var searches = PRESET ? await presetSearches() : [entries(current.forms.frm)];
    views = await viewList();
    var order = views ? [views.current].concat(views.ids.filter(function (id) { return id !== views.current; })) : [null];
    var byId = {};
    var ids = [];
    var have = {};
    for (var v = 0; v < order.length; v++) {
      if (v > 0) { await useView(order[v]); switched = true; }
      var viewKeys = null;
      var skip = false;
      for (var s = 0; s < searches.length && !skip; s++) {
        var seen = {};
        for (var n = 1; n <= MAX_PAGES; n++) {
          banner("Reading LeadMaster, view " + (v + 1) + " of " + order.length + ", page " + n + " (" + ids.length + " records so far)…");
          var d = await page(searches[s], n);
          var names = headers(d);
          if (!names) break;
          if (viewKeys === null) {
            viewKeys = names.map(key);
            var adds = viewKeys.filter(function (k) { return KEEP.indexOf(k) >= 0 && !have[k]; });
            if (v > 0 && !adds.length) { skip = true; break; }
          }
          var fresh = parse(d, names).filter(function (r) { return !seen[r["record id"]] && (seen[r["record id"]] = true); });
          if (!fresh.length) break;
          fresh.forEach(function (r) {
            var id = r["record id"];
            if (!byId[id]) { byId[id] = { "record id": id }; ids.push(id); }
            Object.keys(r).forEach(function (c) { if (byId[id][c] === undefined) byId[id][c] = r[c]; });
          });
        }
      }
      if (viewKeys && !skip) viewKeys.forEach(function (k) { have[k] = true; });
    }
    var all = ids.map(function (id) { return byId[id]; });
    payload = { type: "${LEADMASTER_SYNC_MESSAGE}", csv: csv(all), count: all.length };
    banner("Read " + all.length + " records. Sending them to Rake…");
    send();
  } catch (error) {
    banner("Sync to Rake stopped: " + (error && error.message ? error.message : "LeadMaster didn't answer") + ". No records were changed in LeadMaster.");
  } finally {
    if (switched) {
      try { await useView(views.current); }
      catch (e) { banner("Rake couldn't switch your LeadMaster view back. Pick your usual view under Change View."); }
    }
  }
})();`;

/** The javascript: link a manager drags to their bookmarks bar. */
export function leadMasterBookmarkletHref(rakeUrl: string, preset: LeadMasterSyncPreset | null = null): string {
  const url = new URL(rakeUrl);
  if (url.protocol !== "https:" && url.hostname !== "localhost") throw new Error("Rake URL must be https");
  const presetJson = preset ? JSON.stringify({ label: preset.label, searches: preset.searches }) : "null";
  const source = LEADMASTER_BOOKMARKLET_SOURCE.replace("__RAKE_URL__", url.toString()).replace("__PRESET__", presetJson);
  return `javascript:${encodeURIComponent(source)}`;
}

/** LeadMaster's app hosts, such as websvr1app4.leadmastercrm.com. */
export function isLeadMasterOrigin(origin: string): boolean {
  return /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.leadmastercrm\.com$/.test(origin);
}

/**
 * Splits a CSV into header-carrying parts small enough for one server action
 * (server actions accept 1 MB bodies). Rows never contain raw newlines here
 * except inside quotes, so parts are cut only between complete records.
 */
export function splitCsv(text: string, maxBytes = 600 * 1024): string[] {
  const records: string[] = [];
  let current = "";
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    if (char === "\n" && !quoted) {
      records.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (current) records.push(current);
  const [header, ...rows] = records;
  if (!header) return [];
  const parts: string[] = [];
  let part: string[] = [];
  let size = header.length;
  for (const row of rows) {
    if (part.length && size + row.length + 1 > maxBytes) {
      parts.push([header, ...part].join("\n"));
      part = [];
      size = header.length;
    }
    part.push(row);
    size += row.length + 1;
  }
  if (part.length) parts.push([header, ...part].join("\n"));
  return parts;
}
