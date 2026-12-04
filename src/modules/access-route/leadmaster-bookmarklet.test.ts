import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LEADMASTER_BOOKMARKLET_SOURCE,
  LEADMASTER_SYNC_MESSAGE,
  RAKE_READY_MESSAGE,
  isLeadMasterOrigin,
  leadMasterBookmarkletHref,
  splitCsv,
} from "./leadmaster-bookmarklet";
import { readLeadMasterExport } from "./leadmaster-export";

const RAKE = "https://rake.example.test/access-route/leadmaster";

// A LeadMaster search results page as its search engine renders it. Synthetic people only.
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
      <tr><td></td><td>Entered</td><td>Company</td><td>State</td><td>Contact</td><td>Additional Contacts</td>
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
  });

  it("reads every results page and sends the rows to Rake once Rake is ready", async () => {
    document.body.innerHTML = resultsPage(PAGE_1).replace(/^<html><body>|<\/body><\/html>$/g, "");
    const pages = [resultsPage(PAGE_1), resultsPage(PAGE_2), resultsPage(PAGE_2)];
    const fetchMock = vi.fn(async () => new Response(pages.shift() ?? resultsPage([])));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("alert", vi.fn());
    const post = vi.spyOn(window, "postMessage").mockImplementation(() => undefined);
    vi.spyOn(window, "open").mockReturnValue(window);

    const source = LEADMASTER_BOOKMARKLET_SOURCE.replace("__RAKE_URL__", RAKE).replace(/;\s*$/, "");
    await (new Function(`return ${source}`)() as Promise<void>);

    // Page 3 repeats page 2, which is how LeadMaster answers past the last page.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const pageSent = [...(fetchMock.mock.calls as unknown as [string, RequestInit][])]
      .map(([, init]) => new URLSearchParams(String(init.body)).getAll("searchPage"));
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
    const source = LEADMASTER_BOOKMARKLET_SOURCE.replace("__RAKE_URL__", RAKE).replace(/;\s*$/, "");
    await (new Function(`return ${source}`)() as Promise<void>);
    expect(alertMock).toHaveBeenCalledWith(expect.stringContaining("Open a LeadMaster search results page"));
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
