import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LEADMASTER_SYNC_PRESETS,
  LEADMASTER_SYNC_MESSAGE,
  RAKE_READY_MESSAGE,
  isLeadMasterOrigin,
  leadMasterBookmarkletHref,
  splitCsv,
} from "./leadmaster-bookmarklet";
import { readLeadMasterExport } from "./leadmaster-export";

const RAKE = "https://rake.example.test/access-route/leadmaster";

// A LeadMaster search results page as its search engine renders it: the
// header row carries six blank icon cells where a result row has one
// checkbox cell. Synthetic people only.
function resultsPage(rows: Array<[string, string, string, string, string, string, string]>) {
  const body = rows
    .map(([id, entered, contact, phone, rep, stage, campaign]) => `
      <tr><td><input type="checkbox" name="lstRECDNO" value="${id}"></td><td>${entered}</td><td>Select Record</td>
      <td>NJ</td><td>${contact}</td><td></td><td><a href="javascript:void(0)">${phone}</a></td><td>${rep}</td><td></td>
      <td>${stage}</td><td>${campaign}</td></tr>`)
    .join("");
  return `<html><body>
    <form name="frm" action="https://websvr1app4.leadmastercrm.com/search_Engine.asp" method="post">
      <input type="hidden" name="searchPage" value="1"><input type="hidden" name="criteria" value="x">
    </form>
    <table>
      <tr><td></td><td></td><td></td><td></td><td></td><td></td><td>Entered</td><td>Company</td><td>State</td><td>Contact</td><td>Additional Contacts</td>
      <td>Phone</td><td>Sales Rep.</td><td>Opps</td><td>Stages</td><td>Campaign</td></tr>
      ${body}
    </table></body></html>`;
}

const PAGE_1: Array<[string, string, string, string, string, string, string]> = [
  ["761598", "12/4/2026", "Example, Alex", "(609) 555-0101", "None", "LEAD", "None"],
  ["761596", "12/4/2026", "Example, Blair", "609-555-0102", "Rep One", "OPPORTUNITY", "Self Gen"],
];
const PAGE_2: Array<[string, string, string, string, string, string, string]> = [
  ["761398", "12/1/2026", "Example, Casey", "6095550103", "Rep Two", "WON", "EBC1"],
];

const LEADMASTER_PAGE = { hostname: "websvr1app4.leadmastercrm.com", href: "https://websvr1app4.leadmastercrm.com/frmWelcome.asp" };

/** Runs the bookmarklet as a click would, on a LeadMaster page unless told otherwise. */
async function run(preset: (typeof LEADMASTER_SYNC_PRESETS)[number] | null, location = LEADMASTER_PAGE) {
  const href = leadMasterBookmarkletHref(RAKE, preset);
  const source = decodeURIComponent(href.slice("javascript:".length)).replace(/;\s*$/, "");
  await (new Function("location", `return ${source}`)(location) as Promise<void>);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("Sync to Rake bookmarklet", () => {
  it("is a valid javascript: link for the given Rake page", () => {
    const href = leadMasterBookmarkletHref(RAKE);
    expect(href.startsWith("javascript:")).toBe(true);
    const source = decodeURIComponent(href.slice("javascript:".length));
    expect(source).toContain(`"${RAKE}"`);
    expect(() => new Function(source)).not.toThrow();
    expect(() => leadMasterBookmarkletHref("http://rake.example.test/")).toThrow();
    for (const preset of LEADMASTER_SYNC_PRESETS) {
      const presetSource = decodeURIComponent(leadMasterBookmarkletHref(RAKE, preset).slice("javascript:".length));
      expect(presetSource).toContain(JSON.stringify(preset.searches));
      expect(() => new Function(presetSource)).not.toThrow();
    }
  });

  it("reads every results page and sends the rows to Rake once Rake is ready", async () => {
    document.body.innerHTML = resultsPage(PAGE_1).replace(/^<html><body>|<\/body><\/html>$/g, "");
    const pages = [resultsPage(PAGE_1), resultsPage(PAGE_2), resultsPage(PAGE_2)];
    // No saved views on this account, so the current view is the only one read.
    const fetchMock = vi.fn(async (url: string) =>
      new Response(String(url).includes("search_ChangeView") ? "<html><body></body></html>" : pages.shift() ?? resultsPage([])));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("alert", vi.fn());
    const post = vi.spyOn(window, "postMessage").mockImplementation(() => undefined);
    vi.spyOn(window, "open").mockReturnValue(window);

    await run(null);

    // Page 3 repeats page 2, which is how LeadMaster answers past the last page.
    const searchCalls = (fetchMock.mock.calls as unknown as [string, RequestInit][])
      .filter(([url]) => String(url).endsWith("/search_Engine.asp"));
    expect(searchCalls).toHaveLength(3);
    const pageSent = searchCalls.map(([, init]) => new URLSearchParams(String(init.body)).getAll("searchPage"));
    expect(pageSent).toEqual([["1"], ["2"], ["3"]]);
    expect(post).not.toHaveBeenCalled();

    window.dispatchEvent(new MessageEvent("message", {
      data: { type: RAKE_READY_MESSAGE },
      origin: "https://rake.example.test",
      source: window,
    }));
    expect(post).toHaveBeenCalledTimes(1);
    const [payload, origin] = post.mock.calls[0] as unknown as [{ type: string; csv: string; count: number }, string];
    expect(origin).toBe("https://rake.example.test");
    expect(payload.type).toBe(LEADMASTER_SYNC_MESSAGE);
    expect(payload.count).toBe(3);

    const parsed = readLeadMasterExport({
      text: payload.csv,
      companyId: "00000000-0000-4000-8000-000000000001",
      ingestedAt: "2026-12-04T16:00:00.000Z",
    });
    expect(parsed.rows.map((row) => [row.record_id, row.phone_normalized, row.sales_rep, row.stage, row.campaign])).toEqual([
      ["761598", "+16095550101", "", "LEAD", ""],
      ["761596", "+16095550102", "Rep One", "OPPORTUNITY", "Self Gen"],
      ["761398", "+16095550103", "Rep Two", "WON", "EBC1"],
    ]);
    expect(document.getElementById("rake-sync-banner")?.textContent).toContain("Read 3 records");
  });

  it("explains itself when it isn't on a LeadMaster results page", async () => {
    const alertMock = vi.fn();
    vi.stubGlobal("alert", alertMock);
    const open = vi.spyOn(window, "open");
    await run(null);
    expect(alertMock).toHaveBeenCalledWith(expect.stringContaining("Open a LeadMaster search results page"));
    expect(open).not.toHaveBeenCalled();
  });

  it("runs a preset's own search, reads each view that adds a column, and restores the view", async () => {
    const searchForm = `<html><body><form name="frm" action="search_Engine.asp" method="post">
      <input type="hidden" name="searchPage" value="1">
      <select name="cboEdited"><option value=""></option><option value="last 48 hours">is in the last 48 hours</option></select>
      <select name="cboEntered"><option value=""></option><option value="last 90">is in the last 90 days</option></select>
    </form></body></html>`;
    const views = `<html><body><form name="frm"><select name="views">
      <option value="0" selected>Default View</option><option value="7">New Default View</option><option value="9">Quoted View</option>
    </select></form></body></html>`;
    const statusPage = (rows: Array<[string, string, string, string]>) => `<html><body><table>
      <tr><td></td><td>Contact</td><td>Phone</td><td>Status</td><td>Last Update</td><td>Sales Rep Comments/Notes</td></tr>
      ${rows.map(([id, contact, status, notes]) => `<tr><td><input type="checkbox" name="lstRECDNO" value="${id}"></td>
        <td>${contact}</td><td>(609) 555-0000</td><td>${status}</td><td>12/4/2026 10:15 AM</td><td>${notes}</td></tr>`).join("")}
    </table></body></html>`;
    const quotedPage = `<html><body><table><tr><td></td><td>Contact</td><td>Phone</td><td>Credit</td></tr>
      <tr><td><input type="checkbox" name="lstRECDNO" value="761598"></td><td>Example, Alex</td><td>x</td><td>700</td></tr>
    </table></body></html>`;
    let view = "0";
    const viewPosts: string[] = [];
    const searchBodies: string[] = [];
    const pages: Record<string, string[]> = {
      "0": [resultsPage(PAGE_1), resultsPage(PAGE_1)],
      "7": [
        statusPage([["761598", "Example, Alex", "Appt Set", "Called, set for Tue"], ["761596", "Example, Blair", "Contacted - SNI", ""]]),
        statusPage([["761598", "Example, Alex", "Appt Set", "Called, set for Tue"]]),
      ],
      "9": [quotedPage],
    };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      if (path === "/Search_Form.asp") return new Response(searchForm);
      if (path === "/search_ChangeView.asp" && init?.method === "POST") {
        view = new URLSearchParams(String(init.body)).get("views") ?? view;
        viewPosts.push(view);
        return new Response("ok");
      }
      if (path === "/search_ChangeView.asp") return new Response(views);
      searchBodies.push(String(init?.body));
      return new Response(pages[view].shift() ?? pages[view].at(-1) ?? resultsPage([]));
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("alert", vi.fn());
    const post = vi.spyOn(window, "postMessage").mockImplementation(() => undefined);
    vi.spyOn(window, "open").mockReturnValue(window);

    await run(LEADMASTER_SYNC_PRESETS[0]);

    expect(new URLSearchParams(searchBodies[0]).get("cboEdited")).toBe("last 48 hours");
    // Quoted View adds no column Rake reads, so it is looked at and skipped; then Default View is back.
    expect(viewPosts).toEqual(["7", "9", "0"]);

    window.dispatchEvent(new MessageEvent("message", {
      data: { type: RAKE_READY_MESSAGE },
      origin: "https://rake.example.test",
      source: window,
    }));
    const [payload] = post.mock.calls[0] as unknown as [{ csv: string; count: number }];
    expect(payload.count).toBe(2);
    const parsed = readLeadMasterExport({
      text: payload.csv,
      companyId: "00000000-0000-4000-8000-000000000001",
      ingestedAt: "2026-12-04T16:00:00.000Z",
    });
    expect(parsed.rows.map((row) => [row.record_id, row.phone_normalized, row.stage, row.disposition, row.rep_notes])).toEqual([
      ["761598", "+16095550101", "LEAD", "Appt Set", "Called, set for Tue"],
      ["761596", "+16095550102", "OPPORTUNITY", "Contacted - SNI", null],
    ]);
    expect(parsed.rows[0].vendor_updated_at).toBe("2026-12-04T15:15:00.000Z");
  });

  it("puts the view back when reading fails partway", async () => {
    const views = `<select name="views"><option value="0" selected>A</option><option value="7">B</option></select>`;
    const posts: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      if (path === "/Search_Form.asp") return new Response(`<form name="frm"><select name="cboEdited"><option value="last 48 hours"></option></select></form>`);
      if (path === "/search_ChangeView.asp" && init?.method === "POST") {
        posts.push(new URLSearchParams(String(init.body)).get("views") ?? "");
        return new Response("ok");
      }
      if (path === "/search_ChangeView.asp") return new Response(views);
      if (posts.length) return new Response("down", { status: 500 });
      return new Response(resultsPage(PAGE_1));
    }));
    vi.stubGlobal("alert", vi.fn());
    vi.spyOn(window, "open").mockReturnValue(window);
    await run(LEADMASTER_SYNC_PRESETS[0]);
    expect(posts).toEqual(["7", "0"]);
    expect(document.getElementById("rake-sync-banner")?.textContent).toContain("Sync to Rake stopped");
  });

  it("asks for LeadMaster when a preset is clicked somewhere else", async () => {
    const alertMock = vi.fn();
    vi.stubGlobal("alert", alertMock);
    const open = vi.spyOn(window, "open");
    await run(LEADMASTER_SYNC_PRESETS[0], { hostname: "example.test", href: "https://example.test/" });
    expect(alertMock).toHaveBeenCalledWith(expect.stringContaining("Open LeadMaster first"));
    expect(open).not.toHaveBeenCalled();
  });
});

describe("isLeadMasterOrigin", () => {
  it("accepts LeadMaster app hosts only", () => {
    expect(isLeadMasterOrigin("https://websvr1app4.leadmastercrm.com")).toBe(true);
    expect(isLeadMasterOrigin("https://app4.leadmastercrm.com")).toBe(true);
    expect(isLeadMasterOrigin("http://app4.leadmastercrm.com")).toBe(false);
    expect(isLeadMasterOrigin("https://leadmastercrm.com.example.test")).toBe(false);
    expect(isLeadMasterOrigin("https://evil-leadmastercrm.com")).toBe(false);
  });
});

describe("splitCsv", () => {
  it("cuts between whole records and repeats the header on each part", () => {
    const text = ["a,b", "1,x", '2,"multi\nline"', "3,z"].join("\n");
    expect(splitCsv(text, 12)).toEqual(["a,b\n1,x", 'a,b\n2,"multi\nline"', "a,b\n3,z"]);
    expect(splitCsv(text)).toEqual([text]);
    expect(splitCsv("")).toEqual([]);
  });
});
