// The HTTP client: the headers Siigo requires, pacing and 429s, and the line
// between "refused" and "outcome unknown" for writes.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import {
  describeErrors,
  parseErrors,
  redact,
  request,
  SiigoApiError,
} from '../src/api';
import { ACCESS_KEY, fakeSiigo, isolate } from './helpers';

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

function setup(respond: Parameters<typeof fakeSiigo>[0]) {
  const iso = isolate();
  const f = fakeSiigo(respond);
  cleanups.push(iso.cleanup, f.restore);
  return f;
}

describe('request', () => {
  it('signs in once and sends Partner-Id: siigoapi everywhere', async () => {
    const f = setup((c) =>
      c.url.pathname === '/v1/taxes' ? { json: [] } : undefined,
    );
    await request('GET', '/v1/taxes');
    await request('GET', '/v1/taxes');
    const auth = f.calls.filter((c) => c.url.pathname === '/auth');
    assert.equal(auth.length, 1);
    for (const c of f.calls) assert.equal(c.headers['Partner-Id'], 'siigoapi');
    assert.equal(f.calls[1].headers.Authorization, 'Bearer tok-123');
    assert.equal(f.calls[0].url.host, 'api.siigo.com');
  });

  it('renews the token once on a 401', async () => {
    let n = 0;
    const f = setup((c) =>
      c.url.pathname === '/v1/taxes'
        ? n++ === 0
          ? { status: 401, json: {} }
          : { json: [] }
        : undefined,
    );
    await request('GET', '/v1/taxes');
    assert.equal(f.calls.filter((c) => c.url.pathname === '/auth').length, 2);
  });

  it('waits and retries on 429', async () => {
    let n = 0;
    setup((c) =>
      c.url.pathname === '/v1/taxes'
        ? n++ < 2
          ? {
              status: 429,
              json: { Errors: [{ Code: 'requests_limit' }] },
              headers: { 'Retry-After': '3' },
            }
          : { json: [{ id: 1 }] }
        : undefined,
    );
    assert.deepEqual(await request('GET', '/v1/taxes'), [{ id: 1 }]);
  });

  it('paces itself under the per-minute limit', async () => {
    const f = setup((c) =>
      c.url.pathname === '/v1/taxes' ? { json: [] } : undefined,
    );
    for (let i = 0; i < 25; i++) await request('GET', '/v1/taxes');
    assert.equal(f.calls.length, 26);
  });

  it("a 4xx on a write is a refusal, with Siigo's reason", async () => {
    setup((c) =>
      c.method === 'POST'
        ? {
            status: 400,
            json: {
              Status: 400,
              Errors: [
                {
                  Code: 'invalid_total_payments',
                  Message: 'no',
                  Params: ['payments'],
                },
              ],
            },
          }
        : undefined,
    );
    await assert.rejects(
      request('POST', '/v1/purchases', { body: {} }),
      (e: SiigoApiError) => {
        assert.equal(e.outcome, 'rejected');
        assert.match(e.message, /invalid_total_payments \[payments\]/);
        return true;
      },
    );
  });

  it('a dropped write or a 5xx is an unknown outcome, never retried', async () => {
    let posts = 0;
    setup((c) =>
      c.method === 'POST' && c.url.pathname !== '/auth'
        ? (posts++, { throws: new Error('socket hang up') })
        : undefined,
    );
    await assert.rejects(
      request('POST', '/v1/journals', { body: {} }),
      (e: SiigoApiError) => {
        assert.equal(e.outcome, 'unknown');
        assert.match(e.message, /OUTCOME UNKNOWN/);
        return true;
      },
    );
    assert.equal(posts, 1);
  });

  it('a 500 on a write is an unknown outcome', async () => {
    setup((c) =>
      c.method === 'POST' && c.url.pathname !== '/auth'
        ? { status: 502, json: {} }
        : undefined,
    );
    await assert.rejects(
      request('POST', '/v1/journals', { body: {} }),
      (e: SiigoApiError) => e.outcome === 'unknown',
    );
  });

  it('says why the sign-in failed without leaking the key', async () => {
    setup((c) =>
      c.url.pathname === '/auth'
        ? {
            status: 400,
            json: {
              Errors: [
                {
                  Code: 'invalid_partner_id',
                  Message: `bad ${ACCESS_KEY}`.replace(ACCESS_KEY, 'x'),
                },
              ],
            },
          }
        : undefined,
    );
    await assert.rejects(
      request('GET', '/v1/taxes'),
      (e: Error) =>
        /invalid_partner_id/.test(e.message) && !e.message.includes(ACCESS_KEY),
    );
  });

  it('refuses a path outside the API', async () => {
    setup(() => undefined);
    await assert.rejects(request('GET', '//evil.example/x'), /bad Siigo path/);
  });
});

describe('errors', () => {
  it("reads both of Siigo's casings", () => {
    const upper = parseErrors({
      Status: 400,
      Errors: [{ Code: 'a', Message: 'm', Params: ['x'] }],
    });
    const lower = parseErrors({
      status: 400,
      errors: [{ code: 'a', message: 'm', params: ['x'] }],
    });
    assert.deepEqual(upper, lower);
    assert.equal(describeErrors(upper), 'a [x]: m');
  });

  it('redacts tokens and keys', () => {
    const s = redact(
      'Authorization: Bearer abc.def-123 {"access_key":"s3cret","access_token":"t"}',
    );
    assert.ok(!s.includes('abc.def-123') && !s.includes('s3cret'));
  });
});

describe('write outcomes and waits', () => {
  it('a 408 or 409 on a write is an unknown outcome', async () => {
    for (const status of [408, 409]) {
      cleanups.splice(0).forEach((c) => c());
      setup((c) =>
        c.method === 'POST' && c.url.pathname !== '/auth'
          ? { status, json: { Errors: [{ Code: 'duplicated_document' }] } }
          : undefined,
      );
      await assert.rejects(
        request('POST', '/v1/purchases', { body: {} }),
        (e: SiigoApiError) => e.outcome === 'unknown',
      );
    }
  });

  it('caps a long Retry-After and gives up after three tries', async () => {
    let n = 0;
    setup((c) =>
      c.url.pathname === '/v1/taxes'
        ? (n++, { status: 429, json: {}, headers: { 'Retry-After': '3600' } })
        : undefined,
    );
    await assert.rejects(
      request('GET', '/v1/taxes'),
      (e: SiigoApiError) => e.status === 429,
    );
    assert.equal(n, 4);
  });
});
