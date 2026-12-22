// The local ledger: every document this connector tries to create, written
// BEFORE the request leaves and settled after Siigo answers. It exists for two
// reasons Siigo does not cover:
//
//   · Siigo accepts the same purchase or support document twice (same
//     supplier, same supplier invoice number). Its purchase lists ignore every
//     filter, so a lookup in Siigo can only scan the most recent pages. The
//     ledger remembers every document created from here, however old.
//   · A write that times out may have been created. Its attempt stays
//     "unknown" in the ledger, and every new preview of the same document is
//     refused until a person checks Siigo and settles it with the CLI
//     (`pappcorn-siigo ledger settle`). The assistant cannot settle it: the
//     MCP tools never clear an entry.
//
// One JSON line per event, append-only, mode 600, outside any repository.
// It holds document ids, names and keys, never amounts or credentials.

import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
} from 'node:fs';
import { join } from 'node:path';

import type { Environment } from './config';

export type AttemptStatus = 'pending' | 'created' | 'failed' | 'unknown';

export interface LedgerEvent {
  at: string;
  attempt: string;
  status: AttemptStatus;
  environment: Environment;
  username: string;
  kind: string;
  keys?: string[];
  id?: string;
  name?: string;
  note?: string;
}

export interface Attempt {
  attempt: string;
  status: AttemptStatus;
  kind: string;
  keys: string[];
  id?: string;
  name?: string;
  at: string;
  note?: string;
}

export class Ledger {
  constructor(
    private readonly dir: string,
    private readonly environment: Environment,
    private readonly username: string,
  ) {}

  get path(): string {
    return join(this.dir, 'ledger.jsonl');
  }

  private append(e: Omit<LedgerEvent, 'at' | 'environment' | 'username'>) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const line: LedgerEvent = {
      at: new Date().toISOString(),
      environment: this.environment,
      username: this.username,
      ...e,
    };
    appendFileSync(this.path, `${JSON.stringify(line)}\n`, { mode: 0o600 });
    try {
      chmodSync(this.path, 0o600);
    } catch {
      // best effort
    }
  }

  /** Every attempt for this account and environment, at its latest status.
   *  A `pending` with nothing after it is a process that died mid-request:
   *  its outcome is unknown. */
  attempts(): Attempt[] {
    if (!existsSync(this.path)) return [];
    const byId = new Map<string, Attempt>();
    for (const raw of readFileSync(this.path, 'utf8').split('\n')) {
      if (!raw.trim()) continue;
      let e: LedgerEvent;
      try {
        e = JSON.parse(raw) as LedgerEvent;
      } catch {
        continue;
      }
      if (e.environment !== this.environment) continue;
      if (e.username.toLowerCase() !== this.username.toLowerCase()) continue;
      const prev = byId.get(e.attempt);
      byId.set(e.attempt, {
        attempt: e.attempt,
        kind: e.kind ?? prev?.kind,
        keys: e.keys ?? prev?.keys ?? [],
        status: e.status,
        id: e.id ?? prev?.id,
        name: e.name ?? prev?.name,
        at: prev?.at ?? e.at,
        note: e.note ?? prev?.note,
      });
    }
    return [...byId.values()].map((a) =>
      a.status === 'pending' ? { ...a, status: 'unknown' as const } : a,
    );
  }

  /** The attempts that block a new document carrying any of these keys:
   *  created ones, and those whose outcome nobody knows yet. */
  conflicts(keys: string[]): Attempt[] {
    const want = new Set(keys);
    return this.attempts().filter(
      (a) =>
        (a.status === 'created' || a.status === 'unknown') &&
        a.keys.some((k) => want.has(k)),
    );
  }

  begin(kind: string, keys: string[]): string {
    const attempt = randomBytes(6).toString('hex');
    this.append({ attempt, status: 'pending', kind, keys });
    return attempt;
  }

  settle(
    attempt: string,
    status: Exclude<AttemptStatus, 'pending'>,
    extra: { id?: string; name?: string; note?: string } = {},
  ): void {
    const a = this.attempts().find((x) => x.attempt === attempt);
    if (!a) throw new Error(`No attempt ${attempt} in ${this.path}.`);
    this.append({ attempt, status, kind: a.kind, ...extra });
  }
}
