import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import { loadIdentity, resetConfigCache } from '../src/config';
import { Ledger } from '../src/ledger';

let dir = '';
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

function make(
  env: 'sandbox' | 'production' = 'sandbox',
  user = 'a@example.com',
) {
  dir ||= mkdtempSync(join(tmpdir(), 'siigo-ledger-'));
  return new Ledger(dir, env, user);
}

describe('Ledger', () => {
  it('a created document blocks its keys', () => {
    const l = make();
    const a = l.begin('purchase', ['k1', 'k2']);
    l.settle(a, 'created', { id: 'x', name: 'FC-1-1' });
    assert.equal(l.conflicts(['k2'])[0].name, 'FC-1-1');
    assert.equal(l.conflicts(['k3']).length, 0);
    assert.equal(statSync(l.path).mode & 0o777, 0o600);
  });

  it('a request that never got an answer is unknown, and blocks', () => {
    const l = make();
    l.begin('journal', ['k1']);
    const [c] = l.conflicts(['k1']);
    assert.equal(c.status, 'unknown');
  });

  it('a refused request does not block a corrected retry', () => {
    const l = make();
    const a = l.begin('journal', ['k1']);
    l.settle(a, 'failed');
    assert.equal(l.conflicts(['k1']).length, 0);
  });

  it('a person can settle an unknown outcome', () => {
    const l = make();
    const a = l.begin('journal', ['k1']);
    l.settle(a, 'failed', { note: 'checked: not created' });
    assert.equal(l.conflicts(['k1']).length, 0);
  });

  it('keeps environments and accounts apart', () => {
    const s = make('sandbox');
    s.settle(s.begin('purchase', ['k']), 'created', { id: '1' });
    assert.equal(make('production').conflicts(['k']).length, 0);
    assert.equal(make('sandbox', 'b@example.com').conflicts(['k']).length, 0);
  });
});

describe('settling by hand', () => {
  it('the CLI opens the ledger without the access key', () => {
    const saved = { ...process.env };
    for (const k of Object.keys(process.env))
      if (k.startsWith('SIIGO_')) delete process.env[k];
    process.env.SIIGO_MCP_CREDENTIALS = '/nonexistent/credentials.json';
    resetConfigCache();
    try {
      const id = loadIdentity({
        environment: 'production',
        username: 'admin@example.com',
      });
      assert.equal(id.environment, 'production');
      assert.throws(
        () =>
          loadIdentity({
            environment: 'production',
            username: 'sandbox@siigoapi.com',
          }),
        /declared as production/,
      );
    } finally {
      process.env = saved;
    }
  });
});
