// The one HTTP client. Everything the connector sends goes through request(),
// to one host: Siigo's API. Lessons it encodes, each learned the hard way:
//
//   · Every call carries `Partner-Id: siigoapi`. It is mandatory, and outside
//     Siigo's partner marketplace `siigoapi` is the only value that works: a
//     value of your own (your app's name) gets `400 invalid_partner_id` on
//     every request, auth included.
//   · The token lasts 24 hours (`expires_in: 86400`). It is cached in memory
//     and renewed a little early; a 401 renews it once and retries, since a
//     401 means nothing was processed.
//   · Siigo limits each company to 100 requests a minute (10 in the sandbox)
//     and answers 429 above that. A company whose requests are more than 80%
//     errors over 7 days gets its API user blocked. So the client paces itself
//     under the limit, waits and retries on 429 (a 429 was rejected before
//     processing, so retrying cannot create twice), and the tools check what
//     they can locally before sending.
//   · A write that times out, drops, or gets a 5xx may or may not have been
//     created. A 408 or a 409 on a write is treated the same way. It is
//     NEVER retried here: the error says the outcome is
//     unknown, and the caller must look for the document before trying again.
//   · Errors come in two shapes: `{"Status","Errors":[{"Code","Message",
//     "Params"}]}` from most endpoints, and the same in lower case
//     (`status`, `errors`, `code`...) from /v1/payment-receipts. Both are read.
//   · Nothing secret is ever printed: tokens and the access key are redacted
//     from anything that could reach a message.

import { loadConfig } from './config';

export const API_BASE = 'https://api.siigo.com';
export const PARTNER_ID = 'siigoapi';

/** Siigo's docs ask for 120 s or more on document creation. */
const WRITE_TIMEOUT_MS = 150_000;
const READ_TIMEOUT_MS = 60_000;
const MAX_429_RETRIES = 3;

export interface SiigoErrorEntry {
  code: string;
  message: string;
  params: string[];
}

/** Why a request failed, from the caller's point of view:
 *  · rejected — Siigo answered and refused it: nothing was created.
 *  · unknown  — a write whose outcome cannot be known (timeout, dropped
 *               connection, 5xx). Look before retrying. */
export type FailureOutcome = 'rejected' | 'unknown';

export class SiigoApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly errors: SiigoErrorEntry[],
    readonly outcome: FailureOutcome,
  ) {
    super(message);
    this.name = 'SiigoApiError';
  }

  hasCode(code: string): boolean {
    return this.errors.some((e) => e.code === code);
  }
}

/** Never let a bearer token or an access key out in a message. */
export function redact(s: string): string {
  return String(s)
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(
      /"(access_token|access_key)"\s*:\s*"[^"]*"/gi,
      '"$1":"[REDACTED]"',
    );
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

/** Read Siigo's error entries in either casing. */
export function parseErrors(body: unknown): SiigoErrorEntry[] {
  if (typeof body !== 'object' || body === null) return [];
  const b = body as Record<string, unknown>;
  const list = b.Errors ?? b.errors;
  if (!Array.isArray(list)) return [];
  return list
    .filter(
      (e): e is Record<string, unknown> => typeof e === 'object' && e !== null,
    )
    .map((e) => {
      const params = e.Params ?? e.params ?? e.Param ?? e.param;
      return {
        code: str(e.Code) ?? str(e.code) ?? 'unknown',
        message: redact(str(e.Message) ?? str(e.message) ?? ''),
        params: Array.isArray(params)
          ? params.filter((p): p is string => typeof p === 'string')
          : typeof params === 'string'
            ? [params]
            : [],
      };
    });
}

/** One line per Siigo error, with the field it points at. Capped. */
export function describeErrors(errors: SiigoErrorEntry[]): string {
  const s = errors
    .map(
      (e) =>
        `${e.code}${e.params.length ? ` [${e.params.join(', ')}]` : ''}${
          e.message ? `: ${e.message}` : ''
        }`,
    )
    .join('; ');
  return s.length > 800 ? `${s.slice(0, 799)}…` : s;
}

// ── Pacing ───────────────────────────────────────────────────────────────────

const sent: number[] = [];
let sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let now = () => Date.now();

/** Wait until one more request fits in the last minute's budget. */
async function pace(perMinute: number): Promise<void> {
  for (;;) {
    const t = now();
    while (sent.length && sent[0] <= t - 60_000) sent.shift();
    if (sent.length < perMinute) {
      sent.push(t);
      return;
    }
    await sleep(sent[0] + 60_000 - t + 50);
  }
}

// ── Auth ─────────────────────────────────────────────────────────────────────

let token: { value: string; expiresAt: number; user: string } | null = null;

async function getToken(): Promise<string> {
  const cfg = loadConfig();
  if (token && token.user === cfg.username && token.expiresAt > now())
    return token.value;
  await pace(cfg.ratePerMinute);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Partner-Id': PARTNER_ID },
      body: JSON.stringify({
        username: cfg.username,
        access_key: cfg.accessKey,
      }),
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
  } catch (err) {
    throw new SiigoApiError(
      `Could not reach Siigo to sign in: ${(err as Error).message}`,
      0,
      [],
      'rejected',
    );
  }
  const text = await res.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  if (!res.ok) {
    const errors = parseErrors(body);
    const hint =
      res.status === 401 || res.status === 400
        ? ' Check that the API user and access key are the current ones from Siigo Nube ' +
          '(changing the administrator email, or generating a new key, invalidates the old one).'
        : '';
    throw new SiigoApiError(
      `Siigo refused the sign-in (HTTP ${res.status})${
        errors.length ? `: ${describeErrors(errors)}` : ''
      }.${hint}`,
      res.status,
      errors,
      'rejected',
    );
  }
  const b = body as { access_token?: unknown; expires_in?: unknown };
  if (typeof b?.access_token !== 'string')
    throw new SiigoApiError(
      'Siigo signed in but returned no token.',
      res.status,
      [],
      'rejected',
    );
  const ttl = typeof b.expires_in === 'number' ? b.expires_in : 86_400;
  token = {
    value: b.access_token,
    // Renew ten minutes early (at least a minute out, if Siigo ever answers
    // with a short lifetime).
    expiresAt: now() + Math.max(60, ttl - 600) * 1000,
    user: cfg.username,
  };
  return token.value;
}

// ── Requests ─────────────────────────────────────────────────────────────────

export interface RequestOptions {
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  idempotencyKey?: string;
}

export async function request<T>(
  method: 'GET' | 'POST',
  path: string,
  opts: RequestOptions = {},
): Promise<T> {
  if (!path.startsWith('/v1/')) throw new Error(`bad Siigo path ${path}`);
  const cfg = loadConfig();
  const url = new URL(API_BASE + path);
  for (const [k, v] of Object.entries(opts.query ?? {}))
    if (v !== undefined) url.searchParams.set(k, String(v));
  const isWrite = method !== 'GET';

  let renewed = false;
  for (let attempt = 0; ; attempt++) {
    const bearer = await getToken();
    await pace(cfg.ratePerMinute);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${bearer}`,
      'Partner-Id': PARTNER_ID,
      Accept: 'application/json',
    };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;

    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: AbortSignal.timeout(
          isWrite ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS,
        ),
      });
    } catch (err) {
      throw new SiigoApiError(
        isWrite
          ? `OUTCOME UNKNOWN — ${method} ${path} got no answer (${
              (err as Error).message
            }). Siigo may or may not have created the document. Do NOT send it again: ` +
              'look for it first (siigo_list_documents / siigo_get_document).'
          : `Could not reach Siigo: ${(err as Error).message}`,
        0,
        [],
        isWrite ? 'unknown' : 'rejected',
      );
    }

    const text = await res.text();
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = text;
    }
    if (res.ok) return body as T;

    if (res.status === 401 && !renewed) {
      token = null;
      renewed = true;
      continue;
    }
    if (res.status === 429 && attempt < MAX_429_RETRIES) {
      const after = Number(res.headers.get('retry-after'));
      await sleep(
        Number.isFinite(after) && after > 0
          ? Math.min(after, 60) * 1000
          : 6_000 * 2 ** attempt,
      );
      continue;
    }

    const errors = parseErrors(body);
    const detail = errors.length
      ? describeErrors(errors)
      : typeof body === 'string'
        ? redact(body).slice(0, 300)
        : '';
    // 408: a gateway gave up while Siigo may still be processing. 409
    // `duplicated_document`: an identical request was just processed. Either
    // way the document may exist.
    const unknown =
      isWrite &&
      (res.status >= 500 || res.status === 408 || res.status === 409);
    throw new SiigoApiError(
      unknown
        ? `OUTCOME UNKNOWN — ${method} ${path} → HTTP ${res.status}${
            detail ? `: ${detail}` : ''
          }. Siigo may or may not have created the document. Do NOT send it again: look ` +
            'for it first (siigo_list_documents / siigo_get_document).'
        : `Siigo refused ${method} ${path} (HTTP ${res.status})${
            detail ? `: ${detail}` : ''
          }`,
      res.status,
      errors,
      unknown ? 'unknown' : 'rejected',
    );
  }
}

/** Siigo's paginated lists: `{ pagination: {page, page_size, total_results},
 *  results }`. Some catalog endpoints answer with a bare array instead. */
export interface Page<T> {
  results: T[];
  page: number;
  pageSize: number;
  total: number | undefined;
}

export async function getPage<T>(
  path: string,
  query: Record<string, string | number | undefined> = {},
): Promise<Page<T>> {
  const data = await request<unknown>('GET', path, { query });
  if (Array.isArray(data))
    return {
      results: data as T[],
      page: 1,
      pageSize: data.length,
      total: data.length,
    };
  const d = (data ?? {}) as {
    results?: T[];
    pagination?: { page?: number; page_size?: number; total_results?: number };
  };
  return {
    results: d.results ?? [],
    page: d.pagination?.page ?? Number(query.page ?? 1),
    pageSize: d.pagination?.page_size ?? (d.results ?? []).length,
    total: d.pagination?.total_results,
  };
}

// Test seams only.
export function resetApiState(
  seams: { sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): void {
  token = null;
  sent.length = 0;
  sleep = seams.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  now = seams.now ?? (() => Date.now());
}
