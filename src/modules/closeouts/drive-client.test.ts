// @vitest-environment node
import { generateKeyPairSync, createVerify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createDriveClient, DriveError, readDriveCredentials, serviceAccountAssertion, type FetchLike } from "./drive-client";

const oauth = { kind: "oauth", clientId: "client", clientSecret: "secret", refreshToken: "refresh" } as const;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// Answers the token call, then hands each API call to the test.
function fakeFetch(handler: (url: URL, init: RequestInit) => Response) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const fetchFn: FetchLike = async (input, init = {}) => {
    const url = new URL(input);
    if (url.hostname === "oauth2.googleapis.com") return json({ access_token: "token-1", expires_in: 3600 });
    calls.push({ url, init });
    return handler(url, init);
  };
  return { fetchFn, calls };
}

describe("readDriveCredentials", () => {
  it("reads a service account key", () => {
    expect(
      readDriveCredentials({ GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: "a@b.iam", private_key: "key" }) }),
    ).toEqual({ kind: "service_account", clientEmail: "a@b.iam", privateKey: "key" });
  });

  it("reads OAuth values when all three are set", () => {
    const environment = {
      GOOGLE_DRIVE_OAUTH_CLIENT_ID: "client",
      GOOGLE_DRIVE_OAUTH_CLIENT_SECRET: "secret",
      GOOGLE_DRIVE_OAUTH_REFRESH_TOKEN: "refresh",
    };
    expect(readDriveCredentials(environment)).toEqual(oauth);
    expect(readDriveCredentials({ ...environment, GOOGLE_DRIVE_OAUTH_REFRESH_TOKEN: " " })).toBeNull();
  });

  it("is null for nothing or for a key that is not JSON", () => {
    expect(readDriveCredentials({})).toBeNull();
    expect(readDriveCredentials({ GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON: "not json" })).toBeNull();
  });
});

describe("serviceAccountAssertion", () => {
  it("signs a one-hour Drive assertion with the account's key", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const assertion = serviceAccountAssertion(
      { kind: "service_account", clientEmail: "piw@project.iam.gserviceaccount.com", privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString() },
      new Date("2026-12-16T12:00:00Z"),
    );
    const [header, claims, signature] = assertion.split(".");
    const parsed = JSON.parse(Buffer.from(claims, "base64url").toString());
    expect(parsed).toMatchObject({
      iss: "piw@project.iam.gserviceaccount.com",
      scope: "https://www.googleapis.com/auth/drive",
      aud: "https://oauth2.googleapis.com/token",
    });
    expect(parsed.exp - parsed.iat).toBe(3600);
    expect(createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(publicKey, Buffer.from(signature, "base64url"))).toBe(true);
  });
});

describe("createDriveClient", () => {
  it("looks a child up by app property across shared drives", async () => {
    const { fetchFn, calls } = fakeFetch(() => json({ files: [{ id: "f1", name: "2026-11 Plumsted 3890", appProperties: { piwCloseoutId: "c1" } }] }));
    const found = await createDriveClient(oauth, { fetchFn }).findChild("parent'1", { key: "piwCloseoutId", value: "c1" });
    expect(found).toEqual({ id: "f1", name: "2026-11 Plumsted 3890", appProperties: { piwCloseoutId: "c1" } });
    const { url, init } = calls[0];
    expect(url.searchParams.get("q")).toBe(
      "'parent\\'1' in parents and trashed = false and appProperties has { key='piwCloseoutId' and value='c1' }",
    );
    expect(url.searchParams.get("supportsAllDrives")).toBe("true");
    expect(url.searchParams.get("includeItemsFromAllDrives")).toBe("true");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer token-1");
  });

  it("follows pages when listing a folder", async () => {
    const { fetchFn, calls } = fakeFetch((url) =>
      url.searchParams.get("pageToken")
        ? json({ files: [{ id: "b", name: "b" }] })
        : json({ nextPageToken: "next", files: [{ id: "a", name: "a" }] }));
    const files = await createDriveClient(oauth, { fetchFn }).listChildren("folder");
    expect(files.map((file) => file.id)).toEqual(["a", "b"]);
    expect(files[0].appProperties).toEqual({});
    expect(calls).toHaveLength(2);
  });

  it("uploads a file as one multipart request with its app properties", async () => {
    const { fetchFn, calls } = fakeFetch(() => json({ id: "new", name: "001 IMG.jpg", appProperties: { piwFileJnid: "file-1" } }));
    const file = await createDriveClient(oauth, { fetchFn }).uploadFile({
      parentId: "originals",
      name: "001 IMG.jpg",
      contentType: "image/jpeg",
      bytes: new Uint8Array([255, 216, 255]),
      appProperties: { piwFileJnid: "file-1" },
    });
    expect(file.id).toBe("new");
    const { url, init } = calls[0];
    expect(url.pathname).toBe("/upload/drive/v3/files");
    expect(url.searchParams.get("uploadType")).toBe("multipart");
    const body = (init.body as Buffer).toString("latin1");
    expect(body).toContain('"parents":["originals"]');
    expect(body).toContain('"appProperties":{"piwFileJnid":"file-1"}');
    expect(body).toContain("Content-Type: image/jpeg");
  });

  it("tries once more after a rate limit", async () => {
    let attempts = 0;
    const { fetchFn } = fakeFetch(() => {
      attempts += 1;
      return attempts === 1 ? json({ error: { message: "slow down", errors: [{ reason: "userRateLimitExceeded" }] } }, 403) : json({ files: [] });
    });
    expect(await createDriveClient(oauth, { fetchFn, retryDelayMs: 0 }).listChildren("folder")).toEqual([]);
    expect(attempts).toBe(2);
  });

  it("explains a service account writing outside a shared drive", async () => {
    const { fetchFn } = fakeFetch(() => json({ error: { message: "quota", errors: [{ reason: "storageQuotaExceeded" }] } }, 403));
    const upload = createDriveClient(oauth, { fetchFn }).uploadFile({
      parentId: "p",
      name: "n",
      contentType: "image/jpeg",
      bytes: new Uint8Array([1]),
      appProperties: {},
    });
    await expect(upload).rejects.toMatchObject({ name: "DriveError", terminal: true });
    await expect(upload).rejects.toThrow("shared drive");
  });

  it("treats a missing folder as a setup problem and a server error as worth retrying", async () => {
    const missing = fakeFetch(() => json({ error: { message: "File not found" } }, 404));
    await expect(createDriveClient(oauth, { fetchFn: missing.fetchFn }).listChildren("x")).rejects.toMatchObject({ terminal: true, status: 404 });

    const broken = fakeFetch(() => json({ error: { message: "backend" } }, 503));
    const error = await createDriveClient(oauth, { fetchFn: broken.fetchFn, retryDelayMs: 0 }).listChildren("x").catch((caught) => caught);
    expect(error).toBeInstanceOf(DriveError);
    expect(error.terminal).toBe(false);
    expect(broken.calls).toHaveLength(2);
  });

  it("reports a refused sign-in as a credentials problem", async () => {
    const fetchFn: FetchLike = async () => json({ error: "invalid_grant" }, 400);
    await expect(createDriveClient(oauth, { fetchFn }).listChildren("x")).rejects.toThrow("sign-in was refused");
  });
});
