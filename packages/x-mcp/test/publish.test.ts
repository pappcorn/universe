// x_post end to end, against a fake X. These assert on real effects ("was a
// post created?"), not on messages alone.
//
// What must hold:
//   1. A call without confirm_token publishes NOTHING.
//   2. A wrong, replayed, or content-mismatched token publishes nothing, and
//      costs no call to X.
//   3. The right token publishes exactly once, the exact text approved.
//   4. A post over X's length is refused before any token is issued.
//   5. A credential that speaks as another account cannot preview or post.
//   6. The access token only ever goes to the API host.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

import {
  captureTools,
  fakeX,
  isolate,
  tokenIn,
  USER_ID,
  USERNAME,
  type Call,
} from './helpers';

const cleanup = isolate();
after(() => cleanup());

import { resetConfigCache } from '../src/config';
import { resetAccountCache } from '../src/core';
import { ConfirmationGate } from '../src/gate';
import { registerTools } from '../src/tools';

let meUsername = USERNAME;
let postStatus = 201;
let postJson: unknown = { data: { id: '1900000000000000001', text: '' } };

const x = fakeX((c: Call) => {
  const u = new URL(c.url);
  if (u.host !== 'api.x.com') return undefined;
  if (u.pathname === '/2/users/me')
    return {
      json: { data: { id: USER_ID, username: meUsername, name: 'Example' } },
    };
  if (u.pathname === '/2/tweets' && c.method === 'POST')
    return { status: postStatus, json: postJson };
  if (u.pathname === `/2/users/${USER_ID}/tweets`)
    return {
      json: {
        data: [
          {
            id: '1',
            text: 'uno',
            created_at: '2026-12-01T10:00:00.000Z',
            public_metrics: { impression_count: 10, like_count: 1 },
          },
        ],
      },
    };
  return undefined;
});
after(() => x.restore());

let call: (tool: string, args?: Record<string, unknown>) => Promise<string>;

beforeEach(() => {
  x.calls.length = 0;
  meUsername = USERNAME;
  postStatus = 201;
  postJson = { data: { id: '1900000000000000001', text: '' } };
  resetConfigCache();
  resetAccountCache();
  call = captureTools((s) => registerTools(s, new ConfirmationGate()));
});

const posts = () =>
  x.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/2/tweets'));

const TEXT =
  'Nuevo artículo: cómo le damos memoria a un agente.\n\nhttps://pappcorn.com/blog/memoria';

/** Every URL in a tool's output, whole, so a check compares URLs exactly. */
const urlsIn = (out: string): string[] => out.match(/https:\/\/\S+/g) ?? [];

describe('x_post', () => {
  it('previews without publishing, and shows what the human must see', async () => {
    const out = await call('x_post', { text: TEXT });
    assert.equal(posts().length, 0, 'a preview publishes nothing');
    assert.match(out, /PREVIEW — post on X/);
    assert.match(out, new RegExp(`As:\\s+@${USERNAME}`));
    assert.ok(out.includes(TEXT), 'the exact text is in the preview');
    assert.match(out, /Links:\s+\S/);
    assert.ok(urlsIn(out).includes('https://pappcorn.com/blog/memoria'));
    assert.match(out, /Price:\s+US\$0\.20/);
    assert.match(out, /Length:\s+75 of 280/);
    tokenIn(out);
  });

  it('publishes once with the right token, the exact text, and logs it', async () => {
    const token = tokenIn(await call('x_post', { text: TEXT }));
    const out = await call('x_post', { text: TEXT, confirm_token: token });
    assert.match(out, /PUBLISHED as @examplecorp/);
    assert.ok(
      urlsIn(out).includes(
        'https://x.com/examplecorp/status/1900000000000000001',
      ),
    );
    assert.equal(posts().length, 1);
    assert.deepEqual(posts()[0].body, { text: TEXT });
    assert.equal(posts()[0].headers.Authorization, 'Bearer test-access-token');

    const log = readFileSync(
      join(process.env.X_MCP_LOG_DIR as string, 'actions.jsonl'),
      'utf8',
    )
      .trim()
      .split('\n');
    const entry = JSON.parse(log[log.length - 1]);
    assert.equal(entry.text, TEXT);
    assert.equal(entry.priceUsd, 0.2);
    assert.ok(!JSON.stringify(entry).includes('test-access-token'));
  });

  it('refuses a replayed token', async () => {
    const token = tokenIn(await call('x_post', { text: TEXT }));
    await call('x_post', { text: TEXT, confirm_token: token });
    const before = x.calls.length;
    const out = await call('x_post', { text: TEXT, confirm_token: token });
    assert.match(out, /^REFUSED — nothing was published/);
    assert.equal(posts().length, 1);
    assert.equal(x.calls.length, before, 'a refused token costs no call to X');
  });

  it('refuses a token for different text, and burns it', async () => {
    const token = tokenIn(await call('x_post', { text: TEXT }));
    const out = await call('x_post', {
      text: `${TEXT}!`,
      confirm_token: token,
    });
    assert.match(out, /REFUSED.*not what was previewed/s);
    const again = await call('x_post', { text: TEXT, confirm_token: token });
    assert.match(again, /REFUSED/);
    assert.equal(posts().length, 0);
  });

  it('refuses a token it never issued, with no call to X', async () => {
    const out = await call('x_post', { text: TEXT, confirm_token: 'deadbeef' });
    assert.match(out, /REFUSED/);
    assert.equal(x.calls.length, 0);
  });

  it('refuses a post over 280 before any call or token', async () => {
    const out = await call('x_post', {
      text: 'a'.repeat(270) + ' 🎉🎉🎉🎉🎉🎉',
    });
    assert.match(out, /^ERROR: The post is 283 by X's count; X allows 280/);
    assert.doesNotMatch(out, /confirm_token/);
    assert.equal(x.calls.length, 0);
  });

  it('refuses to preview as an account other than the expected one', async () => {
    meUsername = 'someoneelse';
    const out = await call('x_post', { text: 'hola' });
    assert.match(
      out,
      /posts as @someoneelse, but the connector is set up for @examplecorp/,
    );
    assert.doesNotMatch(out, /confirm_token/);
    assert.equal(posts().length, 0);
  });

  it('reports a duplicate post plainly and publishes nothing new', async () => {
    postStatus = 403;
    postJson = {
      title: 'Forbidden',
      detail: 'You are not allowed to create a Tweet with duplicate content.',
    };
    const token = tokenIn(await call('x_post', { text: 'hola' }));
    const out = await call('x_post', { text: 'hola', confirm_token: token });
    assert.match(
      out,
      /^ERROR: X API error \(HTTP 403\).*duplicate.*Change the text/s,
    );
  });

  it('prices a post without a link at the base rate', async () => {
    const out = await call('x_post', { text: 'sin link' });
    assert.match(out, /Price:\s+US\$0\.015/);
    assert.match(out, /Links:\s+none/);
  });

  it('looks the account up once per process, not once per preview', async () => {
    await call('x_post', { text: 'uno' });
    await call('x_post', { text: 'dos' });
    assert.equal(
      x.calls.filter((c) => c.url.includes('/2/users/me')).length,
      1,
    );
  });
});

describe('x_list_posts', () => {
  it("reads the account's own posts, without replies or reposts", async () => {
    const out = await call('x_list_posts', { count: 3 });
    const read = x.calls.find((c) => c.url.includes('/tweets?'));
    assert.ok(read);
    const q = new URL(read.url).searchParams;
    assert.equal(q.get('max_results'), '5', 'X takes at least 5');
    assert.equal(q.get('exclude'), 'replies,retweets');
    assert.match(out, /impressions 10 · likes 1/);
    assert.ok(urlsIn(out).includes('https://x.com/examplecorp/status/1'));
  });
});
