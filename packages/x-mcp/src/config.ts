// Config and credentials for the X MCP: environment + one credential file → a
// typed object, plus the access-token lifecycle. Shared by the MCP (mcp.ts)
// and the CLI (cli.ts) so both behave identically.
//
// THE ACCESS MODEL — "bring your own X app".
// You create your OWN app in X's developer console (console.x.com), load it
// with pay-per-use credits, and authorize it once while logged in as the
// account that will post (scripts/setup.mjs). The credential lives only on
// your machine. Everything this connector publishes goes out as that account,
// through X's official API v2, never through a browser.
//
// OAUTH 2.0 ONLY. X disabled OAuth 1.0a for apps created after its 2026
// console launch and retires it for every app on 2027-03-31
// (docs.x.com, read 2026-12-11). This connector uses OAuth 2.0 Authorization
// Code with PKCE, with the offline.access scope so X issues a refresh token.
//
// Two ways to supply the credential, checked in this order:
//   1. Environment variables (what the Claude plugin passes from the keychain):
//        X_ACCESS_TOKEN                       — used as is (it lasts 2 hours), or
//        X_REFRESH_TOKEN + X_CLIENT_ID [+ X_CLIENT_SECRET]
//                                             — renewed on demand.
//   2. A credential JSON file — $X_MCP_CREDENTIALS, else
//      ~/.config/pappcorn/x-mcp/credentials.json (chmod 600). This is what
//      scripts/setup.mjs writes, and the recommended path.
//
// TOKEN LIFETIMES. An access token lasts two hours. X's documentation does
// not promise that a refresh token survives being used, so this connector
// treats every refresh as rotating: the refresh token X returns is written to
// disk BEFORE the new access token is used, and the next renewal uses it.
// That state lives in the cache folder, keyed by the credential it grew from,
// so a re-run of the setup starts a fresh chain. Delete the cache folder and
// the chain is lost: run the setup again.
//
// ONE RENEWAL AT A TIME, ACROSS PROCESSES. The MCP server and the CLI can run
// side by side. If both renewed with the same refresh token, the second would
// present a token X had already replaced. A lock file next to the state makes
// renewals take turns, and whoever waited reads the fresh state instead of
// renewing again.
//
// WHERE LOCAL FILES LIVE (same layout as every PappCorn connector):
//   ~/.config/pappcorn/x-mcp/       the credential
//   ~/.cache/pappcorn/x-mcp/        renewed tokens (the rotating chain)
//   ~/.local/state/pappcorn/x-mcp/  the local log of what was published
//
// No credential field is ever printed, logged, or returned by any tool.

import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_CREDENTIALS_PATH = `${homedir()}/.config/pappcorn/x-mcp/credentials.json`;
export const DEFAULT_CACHE_DIR = `${homedir()}/.cache/pappcorn/x-mcp`;
export const DEFAULT_API_URL = 'https://api.x.com';

export interface XCredentials {
  client_id?: string;
  /** Absent for a public client (X's "Native App" type). */
  client_secret?: string;
  access_token?: string;
  /** Epoch seconds. Unknown when the token came from the environment. */
  access_token_expires_at?: number;
  refresh_token?: string;
  scope?: string;
  /** The account the setup authorized, recorded so a later run can tell
   *  whether the credential still speaks as the same account. */
  user_id?: string;
  username?: string;
}

export interface ResolvedConfig {
  creds: XCredentials;
  /** Where the credential came from — a label, never a value. */
  source: string;
  apiUrl: string;
  /** The handle the connector must post as, without @, lower-cased: from
   *  $X_USERNAME, else what the setup recorded. Undefined means unchecked. */
  expectedUsername?: string;
}

/** Local-access failures (no credential, expired, not configured), kept
 *  distinct from API failures so callers can tell "you are not set up" from
 *  "X said no". */
export class XAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'XAccessError';
  }
}

/** A path from the environment. An MCP config's JSON is not a shell, so a
 *  leading ~ arrives as is: expand it here, the way the setup does. */
export function envPath(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (value === '~') return homedir();
  return value.startsWith('~/') ? join(homedir(), value.slice(2)) : value;
}

export function credentialsPath(): string {
  return envPath(process.env.X_MCP_CREDENTIALS) || DEFAULT_CREDENTIALS_PATH;
}

function cacheDir(): string {
  return envPath(process.env.X_MCP_CACHE_DIR) || DEFAULT_CACHE_DIR;
}

// An unset plugin user_config can surface as "" or as the literal unexpanded
// "${user_config.*}" placeholder — both mean "not configured".
function readVar(name: string): string | undefined {
  const v = process.env[name];
  return v && !v.includes('${') ? v.trim() || undefined : undefined;
}

function pretty(path: string): string {
  return path.replace(homedir(), '~');
}

export function normalizeUsername(v: string): string {
  return v.trim().replace(/^@/, '').toLowerCase();
}

function noAccessMessage(path: string): string {
  return (
    'No X credential found. Run the one-time setup, which authorizes your own X app as ' +
    `the account that will post and writes ${pretty(path)}: \`npx -p @pappcorn/x-mcp ` +
    'pappcorn-x-setup --client-id <id> --client-secret-file <path> --username <handle>`. ' +
    'Or set X_REFRESH_TOKEN + X_CLIENT_ID (+ X_CLIENT_SECRET) in the environment. Full ' +
    'walkthrough: docs/setup-x.md.'
  );
}

function readFileCreds(path: string): XCredentials | null {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  try {
    return JSON.parse(raw) as XCredentials;
  } catch {
    throw new XAccessError(
      `${noAccessMessage(path)} (that file exists but is not valid JSON — run the setup again)`,
    );
  }
}

let cached: ResolvedConfig | null = null;

export function loadConfig(): ResolvedConfig {
  if (cached) return cached;

  const apiUrl = (readVar('X_API_URL') || DEFAULT_API_URL).replace(/\/+$/, '');
  const path = credentialsPath();

  const envAccess = readVar('X_ACCESS_TOKEN');
  const envRefresh = readVar('X_REFRESH_TOKEN');
  const envId = readVar('X_CLIENT_ID');
  const envSecret = readVar('X_CLIENT_SECRET');
  const envUser = readVar('X_USERNAME');

  // The file is still consulted on the env path, but only for the account it
  // recorded — so a plugin install can keep the token in the keychain while
  // the setup's record of "which account" stays the guard.
  const fromEnv = Boolean(envAccess || (envRefresh && envId));
  let file: XCredentials | null = null;
  try {
    file = readFileCreds(path);
  } catch (err) {
    if (!fromEnv) throw err;
  }

  let creds: XCredentials;
  let source: string;
  if (fromEnv) {
    creds = {
      access_token: envAccess,
      refresh_token: envRefresh,
      client_id: envId,
      client_secret: envSecret,
    };
    source = 'environment';
  } else if (file) {
    if (!file.access_token && !file.refresh_token) {
      throw new XAccessError(
        `${noAccessMessage(path)} (that file has no token — run the setup again)`,
      );
    }
    if (file.refresh_token && !file.client_id) {
      throw new XAccessError(
        `${pretty(path)} has a refresh token but no client_id, so it cannot be renewed. ` +
          'Run the setup again.',
      );
    }
    creds = file;
    source = `credential file ${pretty(path)}`;
  } else {
    throw new XAccessError(noAccessMessage(path));
  }

  const expected = envUser || file?.username;
  cached = {
    creds,
    source,
    apiUrl,
    expectedUsername: expected ? normalizeUsername(expected) : undefined,
  };
  return cached;
}

// ──────────────────────────────────────────────────────────────────────────────
// Access token lifecycle
// ──────────────────────────────────────────────────────────────────────────────

/** The renewed state of one credential: the newest access token, and the
 *  refresh token to use next. */
interface TokenState {
  access_token: string;
  expires_at: number;
  refresh_token: string;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function formatDate(epochSeconds: number): string {
  return (
    new Date(epochSeconds * 1000).toISOString().slice(0, 16).replace('T', ' ') +
    ' UTC'
  );
}

// Keyed by a digest of the credential the chain started from, so two
// credentials on one machine never share a chain, and a fresh setup (new
// refresh token) starts its own. The digest is not reversible.
function statePath(c: XCredentials): string {
  const id = createHash('sha256')
    .update(`${c.client_id ?? ''}\n${c.refresh_token ?? ''}`)
    .digest('hex')
    .slice(0, 16);
  return `${cacheDir()}/token-${id}.json`;
}

function readState(c: XCredentials): TokenState | null {
  try {
    const s = JSON.parse(readFileSync(statePath(c), 'utf8')) as TokenState;
    return s.access_token && s.refresh_token && s.expires_at ? s : null;
  } catch {
    return null;
  }
}

function writeState(c: XCredentials, s: TokenState): void {
  const dir = cacheDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const p = statePath(c);
  // Private temp file, then rename over the state: a reader never sees a
  // half-written token.
  const tmp = `${p}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // best-effort
    }
    renameSync(tmp, p);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

const fresh = (expiresAt: number) => expiresAt - nowSeconds() > 60;

export const LOCK = {
  waitMs: 20_000,
  staleMs: 60_000,
  pollMs: 100,
  /** The token request gives up well before the lock looks stale, so no other
   *  process ever breaks a lock whose owner is still renewing. */
  fetchMs: 30_000,
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Take the renewal lock for this credential, run `fn`, release. A lock older
 *  than LOCK.staleMs belongs to a process that died mid-renewal, and is
 *  broken. */
async function withLock<T>(c: XCredentials, fn: () => Promise<T>): Promise<T> {
  mkdirSync(cacheDir(), { recursive: true, mode: 0o700 });
  const lock = `${statePath(c)}.lock`;
  const deadline = Date.now() + LOCK.waitMs;
  const nonce = randomBytes(8).toString('hex');
  for (;;) {
    try {
      const fd = openSync(lock, 'wx', 0o600);
      try {
        writeSync(fd, nonce);
      } finally {
        closeSync(fd);
      }
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK.staleMs)
          rmSync(lock, { force: true });
      } catch {
        // removed by its owner meanwhile
      }
      if (Date.now() > deadline) {
        throw new XAccessError(
          `Another process has been renewing the X token for over ${LOCK.waitMs / 1000}s. ` +
            `If none is running, delete ${pretty(lock)} and retry.`,
        );
      }
      await sleep(LOCK.pollMs);
    }
  }
  try {
    return await fn();
  } finally {
    // Only our own lock: if it was broken as stale and someone else holds it
    // now, it is theirs to release.
    try {
      if (readFileSync(lock, 'utf8') === nonce) rmSync(lock, { force: true });
    } catch {
      // already gone
    }
  }
}

/** The token endpoint, X API v2. A confidential client authenticates with
 *  HTTP Basic; a public one sends its client_id in the form. */
export function tokenUrl(): string {
  return `${loadConfig().apiUrl}/2/oauth2/token`;
}

export function tokenRequestInit(
  c: Pick<XCredentials, 'client_id' | 'client_secret'>,
  form: Record<string, string>,
): RequestInit {
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  const body = new URLSearchParams(form);
  if (c.client_secret) {
    headers.Authorization = `Basic ${Buffer.from(
      `${encodeURIComponent(c.client_id ?? '')}:${encodeURIComponent(c.client_secret)}`,
    ).toString('base64')}`;
  } else {
    body.set('client_id', c.client_id ?? '');
  }
  return { method: 'POST', headers, body };
}

async function renew(c: XCredentials, rejected?: string): Promise<string> {
  return withLock(c, async () => {
    // Whoever held the lock before us may have renewed already.
    const state = readState(c);
    if (state && fresh(state.expires_at) && state.access_token !== rejected)
      return state.access_token;

    const refreshToken = state?.refresh_token ?? (c.refresh_token as string);
    const res = await fetch(tokenUrl(), {
      ...tokenRequestInit(c, {
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
      signal: AbortSignal.timeout(LOCK.fetchMs),
    }).catch((err: Error) => {
      if (err.name !== 'TimeoutError') throw err;
      throw new XAccessError(
        `X did not answer the token renewal within ${LOCK.fetchMs / 1000}s. Retry in a moment.`,
      );
    });
    if (!res.ok) {
      // Only X's named error fields, never the request.
      let detail = `HTTP ${res.status}`;
      try {
        const b = (await res.json()) as {
          error?: string;
          error_description?: string;
        };
        if (b.error)
          detail += `: ${b.error}${b.error_description ? ` — ${b.error_description}` : ''}`;
      } catch {
        // non-JSON body
      }
      throw new XAccessError(
        `X refused to renew the access token (${detail}). The refresh token was revoked, ` +
          'already used, or the app was changed (client secret regenerated, app deleted). ' +
          'Run the setup again.',
      );
    }
    const data = (await res.json()) as {
      access_token: string;
      expires_in?: number;
      refresh_token?: string;
    };
    if (!data.access_token) {
      throw new XAccessError(
        'X answered the renewal without an access token. Run the setup again.',
      );
    }
    // Written before it is used: if X rotated the refresh token, losing the new
    // one would lock the connector out.
    writeState(c, {
      access_token: data.access_token,
      expires_at: nowSeconds() + (data.expires_in ?? 7200),
      refresh_token: data.refresh_token ?? refreshToken,
    });
    return data.access_token;
  });
}

function canRefresh(c: XCredentials): boolean {
  return Boolean(c.refresh_token && c.client_id);
}

// One renewal at a time inside this process too.
let inflight: Promise<string> | null = null;

async function renewOnce(c: XCredentials, rejected?: string): Promise<string> {
  // Joining a renewal that someone else started: its token is only good to us
  // if it is not the one X just refused us. Otherwise renew again ourselves.
  while (inflight) {
    const current = inflight;
    const token = await current.catch(() => undefined);
    if (token && token !== rejected) return token;
    if (inflight === current) break;
  }
  if (!inflight) {
    inflight = renew(c, rejected).finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

/** A usable access token: the renewed one while it is valid, the stored one
 *  while it is valid, or a fresh renewal. `forceRefresh` is for the one retry
 *  after a 401; `rejected` is the token X refused, so a request whose 401
 *  arrives after another one renewed takes the new token instead of renewing
 *  again. */
export async function getAccessToken(
  forceRefresh = false,
  rejected?: string,
): Promise<string> {
  const { creds } = loadConfig();

  if (canRefresh(creds)) {
    const state = readState(creds);
    if (state && fresh(state.expires_at) && state.access_token !== rejected)
      return state.access_token;
    if (
      !forceRefresh &&
      !state &&
      creds.access_token &&
      creds.access_token !== rejected &&
      creds.access_token_expires_at &&
      fresh(creds.access_token_expires_at)
    )
      return creds.access_token;
    return renewOnce(creds, rejected);
  }

  if (
    !forceRefresh &&
    creds.access_token &&
    (!creds.access_token_expires_at || fresh(creds.access_token_expires_at))
  )
    return creds.access_token;

  throw new XAccessError(
    forceRefresh
      ? 'X rejected the access token (401) and there is no refresh token to renew it. ' +
          'Run the setup again; it asks for offline.access so X issues one.'
      : 'The access token expired (they last two hours) and there is no refresh token to ' +
          'renew it. Run the setup again.',
  );
}

export function canRenew(): boolean {
  return canRefresh(loadConfig().creds);
}

// Test seam only — no production caller.
export function resetConfigCache(): void {
  cached = null;
  inflight = null;
}
