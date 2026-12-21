// The environment guard: the connector refuses to run when the declared
// environment does not match the credential, and never echoes the key.

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import { checkEnvironment, loadConfig, resetConfigCache } from '../src/config';
import { ACCESS_KEY, isolate } from './helpers';

let cleanup = () => {};
afterEach(() => cleanup());

function load(env: Record<string, string>) {
  const iso = isolate(env);
  cleanup = iso.cleanup;
  resetConfigCache();
  return iso;
}

describe('environment guard', () => {
  it('accepts the sandbox user declared as sandbox', () => {
    load({});
    const cfg = loadConfig();
    assert.equal(cfg.environment, 'sandbox');
    assert.equal(cfg.ratePerMinute, 10);
  });

  it('refuses a real company credential declared as sandbox', () => {
    load({ SIIGO_USERNAME: 'admin@example.com' });
    assert.throws(() => loadConfig(), /declared as sandbox/);
  });

  it('refuses the sandbox credential declared as production', () => {
    load({ SIIGO_ENVIRONMENT: 'production' });
    assert.throws(() => loadConfig(), /declared as production/);
  });

  it('accepts a real company declared as production, paced at 100 a minute', () => {
    load({
      SIIGO_USERNAME: 'admin@example.com',
      SIIGO_ENVIRONMENT: 'production',
    });
    assert.equal(loadConfig().ratePerMinute, 100);
  });

  it('has no default environment', () => {
    load({ SIIGO_ENVIRONMENT: '' });
    assert.throws(
      () => loadConfig(),
      /must be exactly "sandbox" or "production"/,
    );
  });

  it('refuses a misspelled environment', () => {
    load({ SIIGO_ENVIRONMENT: 'prod' });
    assert.throws(() => loadConfig(), /must be exactly/);
  });

  it('is case-insensitive on the sandbox user', () => {
    assert.doesNotThrow(() =>
      checkEnvironment('sandbox', 'Sandbox@SiigoAPI.com'),
    );
  });

  it('never puts the access key in an error', () => {
    load({ SIIGO_USERNAME: 'admin@example.com' });
    try {
      loadConfig();
      assert.fail('should throw');
    } catch (e) {
      assert.ok(!(e as Error).message.includes(ACCESS_KEY));
    }
  });

  it('reads the credential file, with the environment in it', () => {
    const iso = load({
      SIIGO_USERNAME: '',
      SIIGO_ACCESS_KEY: '',
      SIIGO_ENVIRONMENT: '',
    });
    const f = join(iso.dir, 'cred.json');
    writeFileSync(
      f,
      JSON.stringify({
        username: 'admin@example.com',
        access_key: 'k',
        environment: 'production',
      }),
    );
    process.env.SIIGO_MCP_CREDENTIALS = f;
    resetConfigCache();
    const cfg = loadConfig();
    assert.equal(cfg.environment, 'production');
    assert.match(cfg.source, /credential file/);
  });

  it('does not echo a broken credential file', () => {
    const iso = load({ SIIGO_USERNAME: '', SIIGO_ACCESS_KEY: '' });
    const f = join(iso.dir, 'cred.json');
    writeFileSync(f, `{"access_key": "${ACCESS_KEY}"`);
    process.env.SIIGO_MCP_CREDENTIALS = f;
    resetConfigCache();
    assert.throws(
      () => loadConfig(),
      (e: Error) =>
        /not valid JSON/.test(e.message) && !e.message.includes(ACCESS_KEY),
    );
  });
});
