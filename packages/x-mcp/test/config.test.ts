// Where the credential comes from, which account it must speak as, and the
// token lifecycle. X rotates refresh tokens, so losing the newest one locks
// the connector out: the rotation and the cross-process lock get tests, and
// no message may carry a secret.

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

import { fakeX, isolate, tempDir, type Call } from './helpers';
import { DEFAULT_LOG_DIR } from '../src/core';
import {
  credentialsPath,
  DEFAULT_CACHE_DIR,
  DEFAULT_CREDENTIALS_PATH,
  getAccessToken,
  loadConfig,
  LOCK,
  resetConfigCache,
  tokenRequestInit,
  XAccessError,
} from '../src/config';

const files = tempDir();
after(files.cleanup);

let cleanup = () => {};
beforeEach(() => {
  cleanup();
  cleanup = isolate();
  resetConfigCache();
});
after(() => cleanup());

const now = () => Math.floor(Date.now() / 1000);

function writeCreds(obj: Record<string, unknown>): string {
  const p = join(
    files.dir,
    `creds-${Math.random().toString(36).slice(2)}.json`,
  );
  writeFileSync(p, JSON.stringify(obj));
  return p;
}

function useFile(obj: Record<string, unknown>): void {
  delete process.env.X_ACCESS_TOKEN;
  delete process.env.X_USERNAME;
  process.env.X_MCP_CREDENTIALS = writeCreds(obj);
  resetConfigCache();
}

/** A fake token endpoint that rotates: each refresh token works once and
 *  hands back the next one. */
function rotatingX() {
  let n = 0;
  const valid = new Set(['rt-0']);
  const fx = fakeX((c: Call) => {
    if (!c.url.endsWith('/2/oauth2/token')) return undefined;
    const form = new URLSearchParams(c.rawBody as URLSearchParams);
    const rt = form.get('refresh_token') ?? '';
    if (!valid.has(rt))
      return {
        status: 400,
        json: {
          error: 'invalid_request',
          error_description: 'Value passed for the token was invalid.',
        },
      };
    valid.delete(rt);
    n++;
    valid.add(`rt-${n}`);
    return {
      json: {
        access_token: `at-${n}`,
        refresh_token: `rt-${n}`,
        expires_in: 7200,
        token_type: 'bearer',
      },
    };
  });
  return fx;
}

describe('where local files live', () => {
  it('keeps everything under one pappcorn parent, one folder per connector', () => {
    const home = homedir();
    assert.equal(
      DEFAULT_CREDENTIALS_PATH,
      join(home, '.config/pappcorn/x-mcp/credentials.json'),
    );
    assert.equal(DEFAULT_CACHE_DIR, join(home, '.cache/pappcorn/x-mcp'));
    assert.equal(DEFAULT_LOG_DIR, join(home, '.local/state/pappcorn/x-mcp'));
  });
});

describe('loadConfig', () => {
  it('prefers the environment, and keeps the file only as the account guard', () => {
    process.env.X_MCP_CREDENTIALS = writeCreds({
      refresh_token: 'file',
      client_id: 'c',
      username: 'FileAcct',
    });
    delete process.env.X_USERNAME;
    resetConfigCache();
    const cfg = loadConfig();
    assert.equal(cfg.source, 'environment');
    assert.equal(cfg.creds.access_token, 'test-access-token');
    assert.equal(cfg.expectedUsername, 'fileacct');
  });

  it('lets X_USERNAME set the guard, with or without @', () => {
    process.env.X_USERNAME = '@ThePappCorn';
    resetConfigCache();
    assert.equal(loadConfig().expectedUsername, 'thepappcorn');
  });

  it('expands a leading ~ in a path set in an MCP config, as the setup does', () => {
    const saved = process.env.X_MCP_CREDENTIALS;
    try {
      process.env.X_MCP_CREDENTIALS = '~/x/credentials.json';
      assert.equal(credentialsPath(), join(homedir(), 'x/credentials.json'));
    } finally {
      if (saved === undefined) delete process.env.X_MCP_CREDENTIALS;
      else process.env.X_MCP_CREDENTIALS = saved;
    }
  });

  it('treats an unexpanded plugin placeholder as unset', () => {
    process.env.X_ACCESS_TOKEN = '${user_config.access_token}';
    resetConfigCache();
    assert.throws(() => loadConfig(), XAccessError);
  });

  it('reads the credential file and says so, without its contents', () => {
    useFile({ client_id: 'cid', refresh_token: 'rt-secret', username: 'acct' });
    const cfg = loadConfig();
    assert.match(cfg.source, /^credential file /);
    assert.ok(!cfg.source.includes('rt-secret'));
  });

  it('refuses a file with a refresh token but no client id', () => {
    useFile({ refresh_token: 'rt' });
    assert.throws(() => loadConfig(), /no client_id/);
  });

  it('explains how to set up when there is nothing', () => {
    delete process.env.X_ACCESS_TOKEN;
    resetConfigCache();
    assert.throws(() => loadConfig(), /pappcorn-x-setup/);
  });
});

describe('token renewal', () => {
  it('uses a stored access token while it is valid, with no call', async () => {
    useFile({
      client_id: 'c',
      refresh_token: 'rt-0',
      access_token: 'stored',
      access_token_expires_at: now() + 3600,
    });
    const fx = rotatingX();
    try {
      assert.equal(await getAccessToken(), 'stored');
      assert.equal(fx.calls.length, 0);
    } finally {
      fx.restore();
    }
  });

  it('keeps the rotated refresh token and uses it for the next renewal', async () => {
    useFile({
      client_id: 'c',
      client_secret: 's',
      refresh_token: 'rt-0',
      access_token: 'old',
      access_token_expires_at: now() - 10,
    });
    const fx = rotatingX();
    try {
      assert.equal(await getAccessToken(), 'at-1');
      assert.equal(
        await getAccessToken(),
        'at-1',
        'the renewed token is reused',
      );
      // X refuses at-1 early: the next renewal must present rt-1, not rt-0.
      assert.equal(await getAccessToken(true, 'at-1'), 'at-2');
      assert.equal(fx.calls.length, 2);

      // A new process (fresh config) picks the chain up from disk.
      resetConfigCache();
      assert.equal(await getAccessToken(), 'at-2');
      assert.equal(fx.calls.length, 2);
    } finally {
      fx.restore();
    }
  });

  it('authenticates a confidential client with HTTP Basic, and never puts the secret in the body', async () => {
    useFile({ client_id: 'cid', client_secret: 'shh', refresh_token: 'rt-0' });
    const fx = rotatingX();
    try {
      await getAccessToken();
      const c = fx.calls[0];
      assert.equal(
        c.headers.Authorization,
        `Basic ${Buffer.from('cid:shh').toString('base64')}`,
      );
      const form = new URLSearchParams(c.rawBody as URLSearchParams);
      assert.equal(form.get('grant_type'), 'refresh_token');
      assert.equal(form.get('client_secret'), null);
      assert.equal(form.get('client_id'), null);
    } finally {
      fx.restore();
    }
  });

  it('sends the client id in the form for a public client', () => {
    const init = tokenRequestInit(
      { client_id: 'pub' },
      { grant_type: 'refresh_token' },
    );
    assert.equal(
      (init.headers as Record<string, string>).Authorization,
      undefined,
    );
    assert.equal((init.body as URLSearchParams).get('client_id'), 'pub');
  });

  it('renews once when many requests need a token at the same time', async () => {
    useFile({ client_id: 'c', refresh_token: 'rt-0' });
    const fx = rotatingX();
    try {
      const got = await Promise.all([
        getAccessToken(),
        getAccessToken(),
        getAccessToken(),
      ]);
      assert.deepEqual(got, ['at-1', 'at-1', 'at-1']);
      assert.equal(fx.calls.length, 1);
    } finally {
      fx.restore();
    }
  });

  it('renews again when the renewal it joined brings back the token X refused it', async () => {
    useFile({ client_id: 'c', refresh_token: 'rt-0' });
    const fx = rotatingX();
    try {
      // One request starts a renewal with nothing to reject; another, whose
      // at-1 X has just refused, arrives while it is in flight.
      const [a, b] = await Promise.all([
        getAccessToken(),
        getAccessToken(true, 'at-1'),
      ]);
      assert.equal(a, 'at-1');
      assert.equal(b, 'at-2', 'never hands back the refused token');
      assert.equal(fx.calls.length, 2);
    } finally {
      fx.restore();
    }
  });

  it('leaves alone a lock that someone else holds by the time it finishes', async () => {
    useFile({ client_id: 'c', refresh_token: 'rt-0' });
    const cache = process.env.X_MCP_CACHE_DIR as string;
    const { readdirSync, readFileSync } = await import('node:fs');
    let lock = '';
    const fx = fakeX((c: Call) => {
      if (!c.url.endsWith('/2/oauth2/token')) return undefined;
      // While we renew, another process breaks our lock as stale and takes it.
      lock = join(
        cache,
        readdirSync(cache).find((f) => f.endsWith('.lock')) as string,
      );
      writeFileSync(lock, 'someone-else');
      return { json: { access_token: 'at-1', expires_in: 7200 } };
    });
    try {
      assert.equal(await getAccessToken(), 'at-1');
      assert.equal(readFileSync(lock, 'utf8'), 'someone-else');
    } finally {
      fx.restore();
    }
  });

  it('gives up on a token renewal that hangs, before the lock looks stale', async () => {
    useFile({ client_id: 'c', refresh_token: 'rt-0' });
    const real = globalThis.fetch;
    const fetchMs = LOCK.fetchMs;
    LOCK.fetchMs = 50;
    // A real hung request holds a socket open; this stand-in holds a timer,
    // since AbortSignal.timeout's own timer does not keep the process alive.
    globalThis.fetch = ((_: unknown, init: { signal?: AbortSignal }) =>
      new Promise((_r, reject) => {
        const keepAlive = setInterval(() => undefined, 1000);
        init.signal?.addEventListener('abort', () => {
          clearInterval(keepAlive);
          reject(init.signal?.reason);
        });
      })) as typeof fetch;
    try {
      assert.ok(LOCK.fetchMs < LOCK.staleMs);
      await assert.rejects(
        getAccessToken(),
        /did not answer the token renewal/,
      );
    } finally {
      globalThis.fetch = real;
      LOCK.fetchMs = fetchMs;
    }
  });

  it('waits for another process holding the lock, then reads its renewal', async () => {
    useFile({ client_id: 'c', refresh_token: 'rt-0' });
    const fx = rotatingX();
    try {
      // First renewal creates the state and tells us where it lives.
      assert.equal(await getAccessToken(), 'at-1');
      const cache = process.env.X_MCP_CACHE_DIR as string;
      const { readdirSync, renameSync, rmSync } = await import('node:fs');
      const state = readdirSync(cache).find((f) =>
        f.endsWith('.json'),
      ) as string;
      const lock = join(cache, `${state}.lock`);

      // Another process holds the lock and is mid-renewal...
      writeFileSync(lock, '');
      const pending = getAccessToken(true, 'at-1');
      // ...and finishes: it writes the state (as if X answered it) and unlocks.
      await new Promise((r) => setTimeout(r, LOCK.pollMs * 2));
      const tmp = join(cache, 'other.tmp');
      writeFileSync(
        tmp,
        JSON.stringify({
          access_token: 'at-other',
          expires_at: now() + 7200,
          refresh_token: 'rt-1',
        }),
      );
      renameSync(tmp, join(cache, state));
      rmSync(lock);

      assert.equal(
        await pending,
        'at-other',
        'the waiter takes the other renewal',
      );
      assert.equal(fx.calls.length, 1, 'and does not renew again');
    } finally {
      fx.restore();
    }
  });

  it('breaks a stale lock left by a process that died', async () => {
    useFile({ client_id: 'c', refresh_token: 'rt-0' });
    const fx = rotatingX();
    const stale = LOCK.staleMs;
    try {
      LOCK.staleMs = 0;
      const cache = process.env.X_MCP_CACHE_DIR as string;
      // The first renewal names the state file; its lock sits next to it.
      assert.equal(await getAccessToken(), 'at-1');
      const { readdirSync, utimesSync } = await import('node:fs');
      const state = readdirSync(cache).find((f) =>
        f.endsWith('.json'),
      ) as string;
      const lock = join(cache, `${state}.lock`);
      writeFileSync(lock, '');
      const old = new Date(Date.now() - 120_000);
      utimesSync(lock, old, old);
      assert.equal(await getAccessToken(true, 'at-1'), 'at-2');
    } finally {
      LOCK.staleMs = stale;
      fx.restore();
    }
  });

  it('fails cleanly, without the token, when X refuses the renewal', async () => {
    useFile({ client_id: 'c', refresh_token: 'rt-used-elsewhere' });
    const fx = rotatingX();
    try {
      await assert.rejects(getAccessToken(), (err: Error) => {
        assert.ok(err instanceof XAccessError);
        assert.match(err.message, /refused to renew.*Run the setup again/s);
        assert.ok(!err.message.includes('rt-used-elsewhere'));
        return true;
      });
    } finally {
      fx.restore();
    }
  });

  it('says to run the setup when a bare access token is rejected', async () => {
    await assert.rejects(
      getAccessToken(true, 'test-access-token'),
      /no refresh token/,
    );
  });
});
