// The confirmation gate for writes. A document in Siigo is part of a
// company's books, an electronic one reaches the DIAN, and this connector
// cannot delete or annul anything, so no write happens on the first call.
//
// ── THE RULE ────────────────────────────────────────────────────────────────
// A write tool called WITHOUT `confirm_token` writes nothing. It validates the
// document, checks it against the account and for duplicates, shows exactly
// what would be created, and issues a token. The assistant puts that preview
// in front of the human; the human decides; only a second call with the SAME
// arguments and the token writes.
//
// The token is:
//   · random — it cannot be derived from the arguments, so the only way to get
//     one is to produce a preview first;
//   · bound to a fingerprint of the exact document, the account and the
//     environment, so approving one thing never writes another;
//   · single-use — it is spent the moment it is redeemed, BEFORE the API call,
//     so a retry after a timeout can never write twice;
//   · short-lived — it expires, so an approval from hours ago does not quietly
//     authorize something now;
//   · in memory only — restarting the server voids every pending approval.
// A bad token is refused before any network call.
//
// There is deliberately no bypass flag. To approve a batch, preview every
// document, show the person the list, and confirm each token after their yes.

import { randomBytes } from 'node:crypto';

/** Long enough to preview a batch of documents, show them all, and confirm. */
export const TOKEN_TTL_MS = 30 * 60 * 1000;

export type RedeemResult = 'ok' | 'unknown' | 'mismatch' | 'expired';

interface Pending {
  action: string;
  fingerprint: string;
  expiresAt: number;
  payload?: unknown;
}

export class ConfirmationGate {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly now: () => number = Date.now) {}

  /** `payload` is what the preview resolved and the write must reuse. */
  issue(action: string, fp: string, payload?: unknown): string {
    this.sweep();
    const token = randomBytes(12).toString('hex');
    this.pending.set(token, {
      action,
      fingerprint: fp,
      expiresAt: this.now() + TOKEN_TTL_MS,
      payload,
    });
    return token;
  }

  /** Spend a token, handing back the preview's payload when it is good. Any
   *  presented token is consumed whatever the outcome. */
  claim<T = unknown>(
    action: string,
    token: string,
    fp: string,
  ): { verdict: RedeemResult; payload?: T } {
    const p = this.pending.get(token);
    if (!p) return { verdict: 'unknown' };
    this.pending.delete(token);
    if (p.expiresAt <= this.now()) return { verdict: 'expired' };
    if (p.action !== action || p.fingerprint !== fp)
      return { verdict: 'mismatch' };
    return { verdict: 'ok', payload: p.payload as T };
  }

  private sweep(): void {
    const t = this.now();
    for (const [k, v] of this.pending)
      if (v.expiresAt <= t) this.pending.delete(k);
  }
}

export function refusal(result: Exclude<RedeemResult, 'ok'>): string {
  const why = {
    unknown:
      'that confirm_token was never issued by this server, or was already used (tokens are ' +
      'single-use and do not survive a restart).',
    expired: `that confirm_token expired (they last ${TOKEN_TTL_MS / 60000} minutes).`,
    mismatch:
      'the document is not what was previewed: something in it, the tool, or the account ' +
      'changed after the preview. The token is now spent.',
  }[result];
  return (
    `REFUSED — nothing was written to Siigo: ${why}\n` +
    'Call the tool again WITHOUT confirm_token to get a fresh preview, show it to the person ' +
    'you work for, and confirm only after their explicit yes.'
  );
}
