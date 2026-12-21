#!/usr/bin/env node
// Siigo CLI: the shell frontend over the shared core.
//
// IT NEVER WRITES TO SIIGO. Creating documents goes through the MCP tools,
// where every write is previewed and confirmed (gate.ts); a CLI write would be
// a second path around that gate, so there is none. `preview` runs the same
// checks as a write tool and prints what would be sent, without a token.
//
// The one thing only the CLI does is settle the local ledger: after a write
// whose outcome was unknown, a person checks Siigo and records what happened.
// The MCP tools cannot, so an assistant cannot clear its own blocked retry.
//
// Run via: npm run siigo -- <cmd> …
// Exit codes: 0 ok | 1 local config | 2 bad args | 3 Siigo API failure.

import { readFileSync } from 'node:fs';

import { SiigoApiError } from './api';
import { loadIdentity, SiigoConfigError } from './config';
import {
  describeParty,
  environmentBanner,
  findParty,
  getDocument,
  ledger,
  listDocuments,
  preparePlan,
  whoami,
} from './core';
import { KINDS, type DocumentKind, type ReadableKind } from './documents';

function parseFlags(argv: string[]): {
  positional: string[];
  flags: Record<string, string | boolean>;
} {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    if (eq !== -1) flags[a.slice(2, eq)] = a.slice(eq + 1);
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) {
      flags[a.slice(2)] = argv[i + 1];
      i++;
    } else flags[a.slice(2)] = true;
  }
  return { positional, flags };
}

const str = (v: string | boolean | undefined) =>
  typeof v === 'string' ? v : undefined;

const USAGE = `siigo — Siigo CLI (never writes to Siigo)

Usage: npm run siigo -- <command> [flags]

Commands:
  whoami                                   Sign in; the environment and API user
  party <identification> [--branch N]      Find a third party
  list <kind> [--created-start D] [--date-start D] [--date-end D] [--page N]
  get <kind> <id|name>                     One document, as JSON
  preview <kind> --file doc.json [--reference R]
                                           The checks a write tool runs; sends nothing
  ledger [--environment E --username U]    This account's attempts in the local ledger
  ledger settle <attempt> --created <siigo-id> | --not-created
                                           [--environment E --username U]
                                           Record what a person found in Siigo after a
                                           write whose outcome was unknown
  ledger release <attempt> --deleted-in-siigo [--environment E --username U]
                                           Free a created document's keys after a person
                                           annulled or deleted it in Siigo Nube

Kinds: ${Object.keys(KINDS).join(', ')}
Creating documents is MCP-only, behind a preview-and-confirm gate.
`;

function kindArg(v: string | undefined, writable = false): ReadableKind {
  const ok = writable
    ? ['invoice', 'purchase', 'support_document', 'journal', 'payment_receipt']
    : Object.keys(KINDS);
  if (!v || !ok.includes(v)) {
    process.stderr.write(`kind must be one of: ${ok.join(', ')}\n`);
    process.exit(2);
  }
  return v as ReadableKind;
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  const { positional, flags } = parseFlags(rest);
  switch (cmd) {
    case 'whoami': {
      const w = await whoami();
      console.log(
        `${w.environment} · ${environmentBanner(w.environment)}\nAPI user ${w.username} · ${w.source}\nledger ${w.ledger}`,
      );
      return;
    }
    case 'party': {
      if (!positional[0]) throw new UsageError('party <identification>');
      const branch = str(flags.branch);
      const found = await findParty(
        positional[0],
        branch ? Number(branch) : undefined,
      );
      console.log(
        found.length ? found.map(describeParty).join('\n\n') : 'Not found.',
      );
      return;
    }
    case 'list': {
      const kind = kindArg(positional[0]);
      const r = await listDocuments(kind, {
        created_start: str(flags['created-start']),
        date_start: str(flags['date-start']),
        date_end: str(flags['date-end']),
        page: str(flags.page) ? Number(flags.page) : undefined,
      });
      console.log(`page ${r.page} · ${r.results.length} of ${r.total ?? '?'}`);
      for (const d of r.results)
        console.log(
          `${d.name}\t${d.id}\t${d.date}\t${d.total ?? ''}\t${(d.observations ?? '').replace(/\n/g, ' / ').slice(0, 80)}`,
        );
      return;
    }
    case 'get': {
      const kind = kindArg(positional[0]);
      if (!positional[1]) throw new UsageError('get <kind> <id|name>');
      console.log(
        JSON.stringify(await getDocument(kind, positional[1]), null, 2),
      );
      return;
    }
    case 'preview': {
      const kind = kindArg(positional[0], true) as DocumentKind;
      const file = str(flags.file);
      if (!file) throw new UsageError('preview <kind> --file doc.json');
      const plan = await preparePlan(
        kind,
        JSON.parse(readFileSync(file, 'utf8')),
        str(flags.reference),
      );
      console.log(
        [
          `${KINDS[kind].label} · ${environmentBanner(plan.environment)}`,
          ...plan.summary,
          '',
          ...plan.duplicateCheck.map((d) => `dup: ${d}`),
          ...plan.warnings.map((w) => `!  ${w}`),
          ...plan.blocking.map((b) => `✗  ${b}`),
          '',
          plan.blocking.length
            ? 'Would be REFUSED.'
            : 'Would be accepted for confirmation. Nothing was sent.',
        ].join('\n'),
      );
      return;
    }
    case 'ledger': {
      // Opened with the account and environment only: settling needs no
      // access key, so it works where the key lives in the plugin's keychain.
      const l = ledger(
        loadIdentity({
          environment: str(flags.environment),
          username: str(flags.username),
        }),
      );
      if (positional[0] === 'settle') {
        const attempt = positional[1];
        if (!attempt)
          throw new UsageError(
            'ledger settle <attempt> --created <id> | --not-created',
          );
        const current = l.attempts().find((a) => a.attempt === attempt);
        if (!current)
          throw new UsageError(
            `no attempt ${attempt} for this account and environment`,
          );
        if (current.status !== 'unknown')
          throw new UsageError(
            `attempt ${attempt} is already ${current.status}; only an unknown outcome is settled by hand`,
          );
        if (str(flags.created))
          l.settle(attempt, 'created', {
            id: str(flags.created),
            note: 'settled by hand',
          });
        else if (flags['not-created'] === true)
          l.settle(attempt, 'failed', { note: 'settled by hand: not created' });
        else throw new UsageError('give --created <siigo-id> or --not-created');
        console.log(`attempt ${attempt} settled.`);
        return;
      }
      if (positional[0] === 'release') {
        // A created document that a person annulled or deleted in Siigo Nube
        // keeps its keys (supplier number, reference) blocked. Releasing it is
        // a person's statement that it no longer exists.
        const attempt = positional[1];
        const current = l.attempts().find((a) => a.attempt === attempt);
        if (!attempt || !current)
          throw new UsageError(
            `no attempt ${attempt ?? ''} for this account and environment`,
          );
        if (current.status !== 'created')
          throw new UsageError(
            `attempt ${attempt} is ${current.status}, not created`,
          );
        if (flags['deleted-in-siigo'] !== true)
          throw new UsageError(
            `release frees ${current.name ?? current.id} to be created again: confirm with --deleted-in-siigo`,
          );
        l.settle(attempt, 'failed', {
          note: `released by hand: ${current.name ?? current.id} annulled or deleted in Siigo`,
        });
        console.log(`attempt ${attempt} released.`);
        return;
      }
      const attempts = l.attempts();
      console.log(`${l.path}\n${attempts.length} attempts`);
      for (const a of attempts)
        console.log(
          `${a.attempt}\t${a.status}\t${a.kind}\t${a.name ?? a.id ?? ''}\t${a.at}`,
        );
      return;
    }
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      process.stdout.write(USAGE);
      return;
    default:
      throw new UsageError(`unknown command "${cmd}"`);
  }
}

class UsageError extends Error {}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`ERROR: ${msg}\n`);
  process.exit(
    err instanceof UsageError
      ? 2
      : err instanceof SiigoConfigError
        ? 1
        : err instanceof SiigoApiError
          ? 3
          : 1,
  );
});
