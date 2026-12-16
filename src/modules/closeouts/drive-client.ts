import { createSign } from "node:crypto";

// A small Google Drive client: folders, listing and uploads, nothing else.
// It talks to the REST API directly so the export adds no dependency.
//
// Two ways to sign in. A service account has no storage of its own, so it
// can only write into a shared drive. Where the folder lives in a person's
// My Drive, an OAuth refresh token for that person is used instead and the
// files count against their storage.

export type Environment = Record<string, string | undefined>;
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type DriveCredentials =
  | { kind: "service_account"; clientEmail: string; privateKey: string }
  | { kind: "oauth"; clientId: string; clientSecret: string; refreshToken: string };

export type DriveFile = { id: string; name: string; appProperties: Record<string, string> };

export type DriveApi = {
  findChild(parentId: string, property: { key: string; value: string }): Promise<DriveFile | null>;
  createFolder(parentId: string, name: string, appProperties: Record<string, string>): Promise<DriveFile>;
  listChildren(parentId: string): Promise<DriveFile[]>;
  uploadFile(input: {
    parentId: string;
    name: string;
    contentType: string;
    bytes: Uint8Array;
    appProperties: Record<string, string>;
  }): Promise<DriveFile>;
  replaceFileContent(fileId: string, contentType: string, bytes: Uint8Array): Promise<void>;
};

// terminal: trying again will not help (wrong folder, no permission, no
// storage). Anything else is worth another attempt on the next sweep.
export class DriveError extends Error {
  readonly terminal: boolean;
  readonly status: number | null;
  constructor(message: string, options: { terminal: boolean; status?: number | null }) {
    super(message);
    this.name = "DriveError";
    this.terminal = options.terminal;
    this.status = options.status ?? null;
  }
}

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API_URL = "https://www.googleapis.com/drive/v3";
const UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3";
const SCOPE = "https://www.googleapis.com/auth/drive";
const FOLDER_TYPE = "application/vnd.google-apps.folder";
const FILE_FIELDS = "id,name,appProperties";

export function readDriveCredentials(environment: Environment): DriveCredentials | null {
  const serviceAccount = environment.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON?.trim();
  if (serviceAccount) {
    try {
      const parsed = JSON.parse(serviceAccount) as { client_email?: unknown; private_key?: unknown };
      if (typeof parsed.client_email === "string" && typeof parsed.private_key === "string") {
        return { kind: "service_account", clientEmail: parsed.client_email, privateKey: parsed.private_key };
      }
    } catch {
      // Falls through to the OAuth settings, then to "not configured".
    }
  }
  const clientId = environment.GOOGLE_DRIVE_OAUTH_CLIENT_ID?.trim();
  const clientSecret = environment.GOOGLE_DRIVE_OAUTH_CLIENT_SECRET?.trim();
  const refreshToken = environment.GOOGLE_DRIVE_OAUTH_REFRESH_TOKEN?.trim();
  if (clientId && clientSecret && refreshToken) return { kind: "oauth", clientId, clientSecret, refreshToken };
  return null;
}

const base64Url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

export function serviceAccountAssertion(
  credentials: Extract<DriveCredentials, { kind: "service_account" }>,
  now: Date,
): string {
  const issuedAt = Math.floor(now.getTime() / 1_000);
  const unsigned = [
    base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" })),
    base64Url(JSON.stringify({ iss: credentials.clientEmail, scope: SCOPE, aud: TOKEN_URL, iat: issuedAt, exp: issuedAt + 3_600 })),
  ].join(".");
  const signature = createSign("RSA-SHA256").update(unsigned).sign(credentials.privateKey);
  return `${unsigned}.${base64Url(signature)}`;
}

// Drive query strings quote values with single quotes.
const quote = (value: string) => `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function errorDetail(response: Response): Promise<{ message: string; reason: string | null }> {
  try {
    const body = (await response.json()) as { error?: { message?: string; errors?: { reason?: string }[] } };
    return { message: body.error?.message ?? response.statusText, reason: body.error?.errors?.[0]?.reason ?? null };
  } catch {
    return { message: response.statusText, reason: null };
  }
}

const RATE_LIMIT_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);

export function createDriveClient(
  credentials: DriveCredentials,
  options: { fetchFn?: FetchLike; now?: () => Date; retryDelayMs?: number } = {},
): DriveApi {
  const fetchFn: FetchLike = options.fetchFn ?? ((input, init) => fetch(input, init));
  const now = options.now ?? (() => new Date());
  const retryDelayMs = options.retryDelayMs ?? 1_500;
  let token: { value: string; expiresAt: number } | null = null;

  async function accessToken(): Promise<string> {
    if (token && token.expiresAt > now().getTime() + 60_000) return token.value;
    const form =
      credentials.kind === "service_account"
        ? new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion: serviceAccountAssertion(credentials, now()),
          })
        : new URLSearchParams({
            grant_type: "refresh_token",
            client_id: credentials.clientId,
            client_secret: credentials.clientSecret,
            refresh_token: credentials.refreshToken,
          });
    const response = await fetchFn(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    if (!response.ok) {
      // A refused sign-in is a setup problem: a revoked token or a bad key.
      throw new DriveError("Google Drive sign-in was refused. Check the Drive credentials.", {
        terminal: response.status < 500,
        status: response.status,
      });
    }
    const body = (await response.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw new DriveError("Google Drive sign-in returned no token", { terminal: false });
    token = { value: body.access_token, expiresAt: now().getTime() + (body.expires_in ?? 3_600) * 1_000 };
    return token.value;
  }

  // One retry for a rate limit or a server error; Inngest retries the step
  // after that.
  async function request(url: string, init: RequestInit): Promise<Response> {
    for (let attempt = 0; ; attempt += 1) {
      const response = await fetchFn(url, {
        ...init,
        headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${await accessToken()}` },
      });
      if (response.ok) return response;
      const detail = await errorDetail(response);
      const rateLimited = response.status === 429 || (response.status === 403 && RATE_LIMIT_REASONS.has(detail.reason ?? ""));
      const transient = rateLimited || response.status >= 500;
      if (transient && attempt === 0) {
        await wait(retryDelayMs);
        continue;
      }
      if (detail.reason === "storageQuotaExceeded") {
        throw new DriveError(
          "Google Drive refused the upload for lack of storage. A service account can only write into a shared drive.",
          { terminal: true, status: response.status },
        );
      }
      if (response.status === 404) {
        throw new DriveError("The Google Drive folder was not found, or is not shared with the account PIW signs in as.", {
          terminal: true,
          status: 404,
        });
      }
      throw new DriveError(`Google Drive request failed (${response.status}): ${detail.message}`.slice(0, 300), {
        terminal: !transient,
        status: response.status,
      });
    }
  }

  async function list(query: string): Promise<DriveFile[]> {
    const files: DriveFile[] = [];
    let pageToken: string | undefined;
    do {
      const url = new URL(`${API_URL}/files`);
      url.searchParams.set("q", query);
      url.searchParams.set("fields", `nextPageToken,files(${FILE_FIELDS})`);
      url.searchParams.set("pageSize", "200");
      url.searchParams.set("supportsAllDrives", "true");
      url.searchParams.set("includeItemsFromAllDrives", "true");
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      const body = (await (await request(url.toString(), { method: "GET" })).json()) as {
        nextPageToken?: string;
        files?: { id: string; name: string; appProperties?: Record<string, string> }[];
      };
      for (const file of body.files ?? []) files.push({ id: file.id, name: file.name, appProperties: file.appProperties ?? {} });
      pageToken = body.nextPageToken;
    } while (pageToken);
    return files;
  }

  const toFile = (body: { id: string; name: string; appProperties?: Record<string, string> }): DriveFile => ({
    id: body.id,
    name: body.name,
    appProperties: body.appProperties ?? {},
  });

  return {
    async findChild(parentId, property) {
      const found = await list(
        `${quote(parentId)} in parents and trashed = false and appProperties has { key=${quote(property.key)} and value=${quote(property.value)} }`,
      );
      return found[0] ?? null;
    },
    async createFolder(parentId, name, appProperties) {
      const response = await request(`${API_URL}/files?supportsAllDrives=true&fields=${FILE_FIELDS}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, mimeType: FOLDER_TYPE, parents: [parentId], appProperties }),
      });
      return toFile(await response.json());
    },
    listChildren(parentId) {
      return list(`${quote(parentId)} in parents and trashed = false`);
    },
    async uploadFile({ parentId, name, contentType, bytes, appProperties }) {
      const boundary = `piw-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
      const metadata = JSON.stringify({ name, parents: [parentId], appProperties });
      const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`),
        Buffer.from(`--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`),
        Buffer.from(bytes),
        Buffer.from(`\r\n--${boundary}--`),
      ]);
      const response = await request(`${UPLOAD_URL}/files?uploadType=multipart&supportsAllDrives=true&fields=${FILE_FIELDS}`, {
        method: "POST",
        headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
        body,
      });
      return toFile(await response.json());
    },
    async replaceFileContent(fileId, contentType, bytes) {
      await request(`${UPLOAD_URL}/files/${encodeURIComponent(fileId)}?uploadType=media&supportsAllDrives=true`, {
        method: "PATCH",
        headers: { "Content-Type": contentType },
        body: Buffer.from(bytes),
      });
    },
  };
}
