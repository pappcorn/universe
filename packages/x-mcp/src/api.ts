// The thin HTTP layer over X API v2 (api.x.com/2). Every call carries the
// bearer token of the authorized account, and every failure becomes an
// XApiError whose message carries X's own error text and never the request
// (so never the token). Only the configured API host ever sees the token.

import { getAccessToken, loadConfig } from './config';

export class XApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'XApiError';
  }
}

function hint(status: number, detail: string): string {
  const d = detail.toLowerCase();
  if (d.includes('duplicate'))
    return ' X refuses a post identical to a recent one from the same account. Change the text.';
  if (status === 402 || d.includes('credit'))
    return (
      ' The app is out of credits, or has none. Buy credits in the developer console ' +
      '(console.x.com); X fails every billed request until then.'
    );
  switch (status) {
    case 401:
      return ' The access token is invalid or expired; run the setup again.';
    case 403:
      return (
        ' The token lacks a scope this call needs (tweet.write to post), the app is not ' +
        'allowed to write, or X restricted the account. Check the app in console.x.com and run ' +
        'the setup again if you changed its permissions.'
      );
    case 429:
      return ' Rate limit reached (posting: 100 per 15 minutes per account). Wait and retry.';
    default:
      return '';
  }
}

async function errorFrom(res: Response): Promise<XApiError> {
  let detail = '';
  try {
    const text = await res.text();
    try {
      const b = JSON.parse(text) as {
        title?: string;
        detail?: string;
        errors?: Array<{ message?: string; detail?: string }>;
      };
      detail =
        [b.title, b.detail].filter(Boolean).join(': ') ||
        (b.errors ?? [])
          .map((e) => e.detail ?? e.message)
          .filter(Boolean)
          .join('; ') ||
        text;
    } catch {
      detail = text;
    }
  } catch {
    // no body
  }
  const clipped = detail.length > 500 ? `${detail.slice(0, 497)}...` : detail;
  let reset = '';
  const r = res.headers.get('x-rate-limit-reset');
  if (res.status === 429 && r && /^\d+$/.test(r))
    reset = ` Resets at ${new Date(Number(r) * 1000).toISOString()}.`;
  return new XApiError(
    `X API error (HTTP ${res.status})${clipped ? `: ${clipped}` : ''}.${hint(res.status, clipped)}${reset}`,
    res.status,
  );
}

export interface ApiResponse<T> {
  status: number;
  body: T;
}

export async function request<T = unknown>(
  method: 'GET' | 'POST',
  path: string,
  opts: { query?: URLSearchParams; body?: unknown } = {},
): Promise<ApiResponse<T>> {
  const { apiUrl } = loadConfig();
  const qs = opts.query?.toString();
  const url = `${apiUrl}/2/${path}${qs ? `?${qs}` : ''}`;

  const send = (token: string) =>
    fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(opts.body !== undefined
          ? { 'Content-Type': 'application/json' }
          : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });

  const token = await getAccessToken();
  let res = await send(token);
  // One renewal attempt on 401: X can revoke a token before its stated expiry.
  if (res.status === 401) res = await send(await getAccessToken(true, token));
  if (!res.ok) throw await errorFrom(res);

  const text = await res.text();
  let body: unknown = {};
  try {
    if (text) body = JSON.parse(text);
  } catch {
    // A post X accepted must not read as a failure, or someone retries it and
    // pays twice. A read has nothing to show.
    if (method === 'GET') {
      throw new XApiError(
        `X answered HTTP ${res.status} with a body that is not JSON. Try again later.`,
        res.status,
      );
    }
  }
  return { status: res.status, body: body as T };
}
