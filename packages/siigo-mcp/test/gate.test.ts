import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ConfirmationGate, TOKEN_TTL_MS } from '../src/gate';

describe('ConfirmationGate', () => {
  it('redeems a token once, for the content and action it was issued for', () => {
    const gate = new ConfirmationGate();
    const t = gate.issue('create_purchase', 'fp', { x: 1 });
    assert.deepEqual(gate.claim('create_purchase', t, 'fp'), {
      verdict: 'ok',
      payload: { x: 1 },
    });
    assert.equal(gate.claim('create_purchase', t, 'fp').verdict, 'unknown');
  });

  it('refuses another action or other content, and spends the token', () => {
    const gate = new ConfirmationGate();
    const t = gate.issue('create_purchase', 'fp');
    assert.equal(gate.claim('create_journal', t, 'fp').verdict, 'mismatch');
    assert.equal(gate.claim('create_purchase', t, 'fp').verdict, 'unknown');
    const u = gate.issue('create_purchase', 'fp');
    assert.equal(gate.claim('create_purchase', u, 'other').verdict, 'mismatch');
  });

  it('issues random tokens', () => {
    const gate = new ConfirmationGate();
    assert.notEqual(gate.issue('a', 'fp'), gate.issue('a', 'fp'));
  });

  it('expires', () => {
    let now = 0;
    const gate = new ConfirmationGate(() => now);
    const t = gate.issue('a', 'fp');
    now += TOKEN_TTL_MS + 1;
    assert.equal(gate.claim('a', t, 'fp').verdict, 'expired');
  });
});
