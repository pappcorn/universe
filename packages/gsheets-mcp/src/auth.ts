// Auth for the Google Sheets MCP server.
//
// THE ACCESS MODEL — "bring your own Google app".
// You bring your OWN Google credential, and nothing is shared with anyone: the
// credential lives only on your machine. Two kinds are accepted:
//
//   - OAuth (a person). You create your own Google Cloud OAuth client and mint
//     a refresh token by logging in as YOUR OWN Google account (see
//     scripts/mint-token.mjs). The token is bound to that one account and to the
//     scopes you approved.
//   - A service account (an agent). A key for a service account in your own
//     Google Cloud project. It has no Drive of its own worth speaking of: it
//     reaches only the spreadsheets, folders and shared drives that someone
//     explicitly shared with its client_email. No refresh token to expire, and
//     edits are attributed to the service account, not to a person.
//
// Both reach exactly what their identity was given and nothing else. What this
// connector does NOT support is domain-wide delegation: a service account with
// delegation can impersonate *any* user in a Google Workspace domain and cannot
// be limited to one person. For a tool that EDITS shared spreadsheets, that
// difference is the whole security story.
//
// Where the credential comes from, checked in this order (first match wins):
//   1. GSHEETS_SERVICE_ACCOUNT_KEY — path to a service-account key file. Setting
//      it together with the three OAuth variables below is refused as ambiguous.
//   2. GSHEETS_CLIENT_ID + GSHEETS_CLIENT_SECRET + GSHEETS_REFRESH_TOKEN — the
//      Claude plugin path: collected at install time, stored in the OS keychain,
//      passed in as env vars. Nothing touches disk.
//   3. A credential file — $GSHEETS_MCP_CREDENTIALS, else
//      ~/.config/pappcorn-gsheets-mcp/credentials.json. It may hold either the
//      OAuth credential scripts/mint-token.mjs writes, or a service-account key
//      (recognised by "type": "service_account").
//   4. GOOGLE_APPLICATION_CREDENTIALS — only when nothing above is configured,
//      and only if it points at a service-account key (any other file is
//      skipped). Consulted last so a machine-wide variable set for some other
//      tool can never take over an install that already works. Setting only
//      some of the three OAuth variables counts as configured: it is reported
//      as incomplete, never replaced by this fallback.
//
// If none is present the server has no access and says so plainly.
// No credential field is ever printed, logged, or returned by any tool.

import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  chmodSync,
} from 'node:fs';
import { createSign } from 'node:crypto';
import { homedir } from 'node:os';

// spreadsheets   = read AND write every spreadsheet the signed-in account can
//                  already open. This is the one that does the actual work.
// drive.readonly = find a spreadsheet by name, and read an .xlsx before
//                  converting it. Needed only by sheet_locate / sheet_import_xlsx.
// drive.file     = create the converted Google Sheet (scoped to files this app
//                  creates — it can never touch the rest of your Drive).
//
// To narrow: drop drive.readonly and drive.file if you always pass explicit
// spreadsheet ids and never import .xlsx. See README → "Narrowing the scopes".
export const SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.file',
];
const SCOPE = SCOPES.join(' ');

const DEFAULT_CREDENTIALS_PATH = `${homedir()}/.config/pappcorn-gsheets-mcp/credentials.json`;
const TOKEN_CACHE_DIR = `${homedir()}/.cache/pappcorn-gsheets-mcp`;
const TOKEN_CACHE_PATH = `${TOKEN_CACHE_DIR}/token.json`;

export interface SheetsCredentials {
  client_id: string;
  client_secret: string;
  refresh_token: string;
  /** The account that granted the token. Written by mint-token; informational. */
  account?: string;
}

/** The two fields of a service-account key this connector uses. Everything else
 *  in the key file is ignored — including its token_uri: the assertion is only
 *  ever sent to Google's own token endpoint, whatever the file says. */
export interface ServiceAccountKey {
  client_email: string;
  private_key: string;
}

export type Credential =
  | ({ kind: 'oauth' } & SheetsCredentials)
  | ({ kind: 'service_account' } & ServiceAccountKey);

interface CachedToken {
  account: string;
  scope: string;
  access_token: string;
  expires_at: number;
}

// Local-access failures (no credential, unreadable, revoked), kept distinct from
// API failures so callers can tell "you are not set up" from "Google said no".
export class SheetsAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SheetsAccessError';
  }
}

export function credentialsPath(): string {
  return process.env.GSHEETS_MCP_CREDENTIALS || DEFAULT_CREDENTIALS_PATH;
}

/** Every file this connector may read a credential from, whichever one is in
 *  use right now. drive_upload refuses them: a key file can live anywhere on
 *  disk and be called anything, so its name alone does not give it away. */
export function credentialFilePaths(
  env: Record<string, string | undefined> = process.env,
): string[] {
  return [
    DEFAULT_CREDENTIALS_PATH,
    clean(env.GSHEETS_MCP_CREDENTIALS),
    clean(env.GSHEETS_SERVICE_ACCOUNT_KEY),
    clean(env.GOOGLE_APPLICATION_CREDENTIALS),
  ].filter((p): p is string => Boolean(p));
}

const pretty = (path: string) => path.replace(homedir(), '~');

// The single "no access" voice, so a misconfigured install always reads the
// same. Never mentions any secret.
function noAccessMessage(path: string): string {
  return (
    'No Google Sheets credential found. Either set GSHEETS_CLIENT_ID + ' +
    `GSHEETS_CLIENT_SECRET + GSHEETS_REFRESH_TOKEN in the environment, create ${pretty(path)} ` +
    'by running the one-time setup: `npx -p @pappcorn/gsheets-mcp pappcorn-gsheets-setup ' +
    '--client <your-oauth-client.json>`, or point GSHEETS_SERVICE_ACCOUNT_KEY at a ' +
    'service-account key file. Full walkthrough: README.md.'
  );
}

/** Reads a file, or returns null if it does not exist / cannot be read.
 *  Injected so credential selection can be tested without touching disk. */
export type FileReader = (path: string) => string | null;

const readFileOrNull: FileReader = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
};

// An unset plugin user_config can surface as "" or as the literal unexpanded
// "${user_config.*}" placeholder — both mean "not configured".
const clean = (v: string | undefined) =>
  v && !v.includes('${') ? v : undefined;

// Parse a credential file without ever echoing it: JSON.parse errors quote the
// input, so the error is swallowed and replaced with a fixed sentence.
function parseJsonFile(raw: string, path: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object') {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  throw new SheetsAccessError(
    `${pretty(path)} exists but is not a valid JSON credential file.`,
  );
}

function asServiceAccount(
  json: Record<string, unknown>,
  path: string,
): Credential {
  const { client_email, private_key } = json;
  if (
    typeof client_email !== 'string' ||
    !client_email ||
    typeof private_key !== 'string' ||
    !private_key
  ) {
    throw new SheetsAccessError(
      `${pretty(path)} looks like a service-account key but is missing client_email or ` +
        'private_key. Download a fresh JSON key for the service account.',
    );
  }
  return { kind: 'service_account', client_email, private_key };
}

function loadServiceAccountFile(
  path: string,
  read: FileReader,
  source: string,
): Credential {
  const raw = read(path);
  if (raw === null) {
    throw new SheetsAccessError(
      `${source} points at ${pretty(path)}, which does not exist or cannot be read.`,
    );
  }
  const json = parseJsonFile(raw, path);
  if (json.type !== 'service_account') {
    throw new SheetsAccessError(
      `${source} points at ${pretty(path)}, which is not a service-account key ` +
        '("type": "service_account"). For an OAuth credential, use GSHEETS_MCP_CREDENTIALS.',
    );
  }
  return asServiceAccount(json, path);
}

/** The parsed file if it is a service-account key, else null. Never throws, so
 *  it never quotes the file either. */
function serviceAccountJsonOrNull(
  raw: string | null,
): Record<string, unknown> | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      (parsed as Record<string, unknown>).type === 'service_account'
    ) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // not JSON: not a service-account key
  }
  return null;
}

/** Decide which credential to use. Pure apart from the injected reader, so
 *  the precedence (see the header of this file) is tested directly. */
export function selectCredential(
  env: Record<string, string | undefined>,
  read: FileReader = readFileOrNull,
): Credential {
  const saKeyPath = clean(env.GSHEETS_SERVICE_ACCOUNT_KEY);
  const envId = clean(env.GSHEETS_CLIENT_ID);
  const envSecret = clean(env.GSHEETS_CLIENT_SECRET);
  const envRefresh = clean(env.GSHEETS_REFRESH_TOKEN);
  const oauthInEnv = Boolean(envId && envSecret && envRefresh);

  // Two explicit credentials of different kinds: guessing would surprise
  // someone either way, so ask instead.
  if (saKeyPath && oauthInEnv) {
    throw new SheetsAccessError(
      'Two Google credentials are configured: GSHEETS_SERVICE_ACCOUNT_KEY and the OAuth ' +
        'variables (GSHEETS_CLIENT_ID / GSHEETS_CLIENT_SECRET / GSHEETS_REFRESH_TOKEN). ' +
        'Unset one of them so it is clear which identity edits your spreadsheets.',
    );
  }

  // 1. Service-account key, named explicitly.
  if (saKeyPath) {
    return loadServiceAccountFile(
      saKeyPath,
      read,
      'GSHEETS_SERVICE_ACCOUNT_KEY',
    );
  }

  // 2. OAuth in the environment (the plugin path — keychain-backed).
  if (oauthInEnv) {
    return {
      kind: 'oauth',
      client_id: envId!,
      client_secret: envSecret!,
      refresh_token: envRefresh!,
      account: env.GSHEETS_ACCOUNT,
    };
  }

  // 3. Credential file: OAuth (the mint-token path) or a service-account key.
  const path = env.GSHEETS_MCP_CREDENTIALS || DEFAULT_CREDENTIALS_PATH;
  const raw = read(path);
  if (raw !== null) {
    const json = parseJsonFile(raw, path);
    if (json.type === 'service_account') return asServiceAccount(json, path);
    const { client_id, client_secret, refresh_token, account } = json;
    if (
      typeof client_id !== 'string' ||
      !client_id ||
      typeof client_secret !== 'string' ||
      !client_secret ||
      typeof refresh_token !== 'string' ||
      !refresh_token
    ) {
      throw new SheetsAccessError(
        `${noAccessMessage(
          path,
        )} (that file exists but is missing fields — re-run the setup script)`,
      );
    }
    return {
      kind: 'oauth',
      client_id,
      client_secret,
      refresh_token,
      account: typeof account === 'string' ? account : undefined,
    };
  }

  // A half-filled OAuth setup is something configured, not nothing: finishing
  // it is the fix, so say which variable is missing instead of picking up some
  // other identity below.
  const missingOauth = [
    ['GSHEETS_CLIENT_ID', envId],
    ['GSHEETS_CLIENT_SECRET', envSecret],
    ['GSHEETS_REFRESH_TOKEN', envRefresh],
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missingOauth.length > 0 && missingOauth.length < 3) {
    throw new SheetsAccessError(
      `The OAuth credential is only partly configured: ${missingOauth.join(
        ', ',
      )} ${missingOauth.length === 1 ? 'is' : 'are'} not set. ${noAccessMessage(path)}`,
    );
  }

  // 4. GOOGLE_APPLICATION_CREDENTIALS — last resort, service accounts only.
  // Skipped when GSHEETS_MCP_CREDENTIALS names a file that is missing: that is
  // a typo to report, not a cue to go looking elsewhere. A file that is not a
  // service-account key (missing, unreadable, not JSON, or another credential
  // type) belongs to some other tool and is skipped, not reported.
  const adcPath = clean(env.GOOGLE_APPLICATION_CREDENTIALS);
  if (adcPath && !env.GSHEETS_MCP_CREDENTIALS) {
    const adc = serviceAccountJsonOrNull(read(adcPath));
    if (adc) return asServiceAccount(adc, adcPath);
  }

  throw new SheetsAccessError(noAccessMessage(path));
}

let cachedCredential: Credential | null = null;

// Preflight + load. Any failure resolves to a clean SheetsAccessError — never
// a stack trace, never a credential field.
export function loadCredential(): Credential {
  if (!cachedCredential) cachedCredential = selectCredential(process.env);
  return cachedCredential;
}

/** Which identity this connector acts as, without any secret. */
export function credentialIdentity(): {
  kind: Credential['kind'];
  email?: string;
} {
  const cred = loadCredential();
  return cred.kind === 'service_account'
    ? { kind: cred.kind, email: cred.client_email }
    : { kind: cred.kind, email: cred.account };
}

function readCachedToken(account: string): string | null {
  if (!existsSync(TOKEN_CACHE_PATH)) return null;
  try {
    const cached = JSON.parse(
      readFileSync(TOKEN_CACHE_PATH, 'utf8'),
    ) as CachedToken;
    if (cached.account !== account) return null;
    if (cached.scope !== SCOPE) return null;
    if (
      !cached.expires_at ||
      cached.expires_at - Math.floor(Date.now() / 1000) < 60
    )
      return null;
    return cached.access_token;
  } catch {
    return null;
  }
}

function writeCachedToken(
  account: string,
  access_token: string,
  expires_at: number,
): void {
  mkdirSync(TOKEN_CACHE_DIR, { recursive: true });
  writeFileSync(
    TOKEN_CACHE_PATH,
    JSON.stringify({
      account,
      scope: SCOPE,
      access_token,
      expires_at,
    } satisfies CachedToken),
    { mode: 0o600 },
  );
  try {
    chmodSync(TOKEN_CACHE_PATH, 0o600);
  } catch {
    // best-effort; ignore if the filesystem doesn't support it
  }
}

// Google's token endpoint. Fixed on purpose: a key file's own token_uri is
// never followed, so a tampered file cannot send a signed assertion elsewhere.
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';

const base64url = (input: string | Buffer) =>
  Buffer.from(input).toString('base64url');

/** Build the signed JWT a service account trades for an access token
 *  (RFC 7523, RS256). Valid for one hour from `nowSeconds`. */
export function signServiceAccountJwt(
  key: ServiceAccountKey,
  scope: string,
  nowSeconds: number,
): string {
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(
    JSON.stringify({
      iss: key.client_email,
      scope,
      aud: TOKEN_URL,
      iat: nowSeconds,
      exp: nowSeconds + 3600,
    }),
  );
  const signingInput = `${header}.${claims}`;
  let signature: Buffer;
  try {
    signature = createSign('RSA-SHA256')
      .update(signingInput)
      .sign(key.private_key);
  } catch {
    // The crypto error is dropped on purpose: never risk echoing key material.
    throw new SheetsAccessError(
      "Could not sign with the service account's private_key — the key file looks damaged. " +
        'Download a fresh JSON key for the service account.',
    );
  }
  return `${signingInput}.${base64url(signature)}`;
}

function tokenRequestBody(cred: Credential, now: number): URLSearchParams {
  if (cred.kind === 'service_account') {
    return new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: signServiceAccountJwt(cred, SCOPE, now),
    });
  }
  return new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: cred.client_id,
    client_secret: cred.client_secret,
    refresh_token: cred.refresh_token,
  });
}

// Trade the credential for a short-lived access token (or serve the cached one).
export async function getAccessToken(): Promise<string> {
  const cred = loadCredential();
  const account =
    cred.kind === 'service_account'
      ? `service_account:${cred.client_email}`
      : cred.account || 'default';
  const cached = readCachedToken(account);
  if (cached) return cached;

  const now = Math.floor(Date.now() / 1000);
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: tokenRequestBody(cred, now),
  });
  if (!res.ok) {
    const body = await res.text();
    let errorCode: string | undefined;
    try {
      errorCode = (JSON.parse(body) as { error?: string }).error;
    } catch {
      // non-JSON error body — fall through to the generic error below
    }
    if (cred.kind === 'service_account') {
      // The request is never echoed; the body carries only Google's error.
      throw new SheetsAccessError(
        `Google refused the service-account key (HTTP ${res.status}): ${body}\n` +
          'Common causes: the key was deleted or disabled in the Google Cloud console, the ' +
          'service account itself was disabled, or the system clock is off by minutes.',
      );
    }
    if (errorCode === 'invalid_grant') {
      throw new SheetsAccessError(
        'The refresh token is no longer valid. The three usual causes: (1) your OAuth app is ' +
          'still in "Testing" publishing status, which expires refresh tokens after 7 days — ' +
          'publish it to Production; (2) the Google account password changed, which revokes ' +
          "tokens; (3) access was revoked from the Google account's third-party access " +
          'settings. Re-run the setup script to fix.',
      );
    }
    // The request is never echoed; the body carries only Google's error.
    throw new Error(
      `Google token exchange failed (HTTP ${res.status}): ${body}\n` +
        'Common causes: the Google Sheets API (or Drive API) is not enabled on your Google ' +
        'Cloud project, the client secret was rotated, or the system clock is skewed.',
    );
  }
  const data = (await res.json()) as {
    access_token: string;
    expires_in?: number;
  };
  writeCachedToken(account, data.access_token, now + (data.expires_in ?? 3600));
  return data.access_token;
}

// Google access tokens go in a standard Bearer header.
export async function authHeaders(
  extra: Record<string, string> = {},
): Promise<Record<string, string>> {
  return { Authorization: `Bearer ${await getAccessToken()}`, ...extra };
}
