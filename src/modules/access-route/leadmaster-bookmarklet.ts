// "Sync to Rake": a bookmarklet a manager clicks while a LeadMaster search
// results page is open. It runs in their own LeadMaster session, pages
// through every result with the same request LeadMaster's own pager makes,
// and hands the rows to Rake's LeadMaster page (opened in their own Rake
// session) with postMessage. Rake imports them with the CSV upload path.
//
// It reads only. It never clicks, saves or changes anything in LeadMaster,
// adds no credential anywhere, and is the bridge until LeadMaster's API key
// arrives.
//
// The source is plain ES2017 in a string, not a compiled function, so the
// bundler cannot rename or instrument it. __RAKE_URL__ is replaced with the
// Rake page that receives the rows.

export const LEADMASTER_SYNC_MESSAGE = "leadmaster-sync";
export const RAKE_READY_MESSAGE = "rake-leadmaster-ready";
export const LEADMASTER_SYNC_MAX_PAGES = 100;

export const LEADMASTER_BOOKMARKLET_SOURCE = String.raw`(async function () {
  var RAKE = "__RAKE_URL__";
  var RAKE_ORIGIN = new URL(RAKE).origin;
  var MAX_PAGES = ${LEADMASTER_SYNC_MAX_PAGES};
  var KEEP = ["entered", "company", "state", "contact", "phone", "email", "sales rep", "stages", "stage", "campaign", "workgroup",
    "disposition", "status", "lead status", "last updated", "last update", "number of call attempts", "call attempts"];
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
  function headers(d) {
    var rows = d.querySelectorAll("tr");
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].querySelector("tr")) continue;
      var names = [];
      for (var k = 0; k < rows[i].children.length; k++) names.push(clean(rows[i].children[k].textContent));
      var keys = names.map(key);
      if (keys.indexOf("entered") >= 0 && keys.indexOf("phone") >= 0) return names;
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
  function banner(d, message) {
    var el = d.getElementById("rake-sync-banner");
    if (!el) {
      el = d.createElement("div");
      el.id = "rake-sync-banner";
      el.style.cssText = "position:fixed;top:12px;right:12px;z-index:2147483647;background:#111;color:#fff;padding:12px 16px;border-radius:8px;font:14px/1.4 sans-serif;max-width:360px";
      d.body.appendChild(el);
    }
    el.textContent = message;
  }
  async function page(form, n) {
    var data = new FormData(form);
    data.set("searchPage", String(n));
    var body = new URLSearchParams();
    data.forEach(function (v, k) { if (typeof v === "string") body.append(k, v); });
    var res = await fetch(form.action, { method: "POST", body: body, credentials: "include" });
    if (!res.ok) throw new Error("LeadMaster answered " + res.status);
    return new DOMParser().parseFromString(await res.text(), "text/html");
  }

  var doc = resultsDoc();
  if (!doc) { alert("Open a LeadMaster search results page first, then click Sync to Rake again."); return; }
  var names = headers(doc);
  if (!names) { alert("This LeadMaster results page has no Entered and Phone columns, so Rake can't match it."); return; }
  var win = window.open(RAKE, "rake_leadmaster_sync");
  if (!win) { alert("The browser blocked the Rake window. Allow pop-ups for LeadMaster and click Sync to Rake again."); return; }

  var payload = null;
  var ready = false;
  var sent = false;
  function send() {
    if (ready && payload && !sent) { sent = true; win.postMessage(payload, RAKE_ORIGIN); }
  }
  window.addEventListener("message", function (e) {
    if (e.source === win && e.origin === RAKE_ORIGIN && e.data && e.data.type === "${RAKE_READY_MESSAGE}") { ready = true; send(); }
  });

  try {
    var form = doc.forms.frm;
    var seen = {};
    var all = [];
    for (var n = 1; n <= MAX_PAGES; n++) {
      banner(doc, "Reading LeadMaster results, page " + n + " (" + all.length + " records so far)…");
      var fresh = parse(await page(form, n), names).filter(function (r) { return !seen[r["record id"]] && (seen[r["record id"]] = true); });
      if (!fresh.length) break;
      all = all.concat(fresh);
    }
    payload = { type: "${LEADMASTER_SYNC_MESSAGE}", csv: csv(all), count: all.length };
    banner(doc, "Read " + all.length + " records. Sending them to Rake…");
    send();
  } catch (error) {
    banner(doc, "Sync to Rake stopped: " + (error && error.message ? error.message : "LeadMaster didn't answer") + ". Nothing was changed in LeadMaster.");
  }
})();`;

/** The javascript: link a manager drags to their bookmarks bar. */
export function leadMasterBookmarkletHref(rakeUrl: string): string {
  const url = new URL(rakeUrl);
  if (url.protocol !== "https:" && url.hostname !== "localhost") throw new Error("Rake URL must be https");
  const source = LEADMASTER_BOOKMARKLET_SOURCE.replace("__RAKE_URL__", url.toString());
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
