#!/usr/bin/env node
// X CLI: the shell frontend over the shared core. Every command is a thin
// wrapper: parse flags, call a core function (the same code the MCP uses),
// format the result.
//
// READ-ONLY ON PURPOSE. Publishing goes through the MCP tool, where every post
// is previewed and confirmed (gate.ts). A CLI publish command would be a second
// path around that gate, so there is none.
//
// Run via: npm run x -- <cmd> …
// Exit codes: 0 ok | 1 local config | 2 bad args | 3 X API failure.
// The CLI never prints a token.

import { readFileSync } from 'node:fs';

import { XApiError } from './api';
import { canRenew, loadConfig } from './config';
import { getCheckedAccount, listPosts } from './core';
import { formatUsd, MAX_WEIGHTED_LENGTH, measure } from './text';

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
    if (eq !== -1) {
      flags[a.slice(2, eq)] = a.slice(eq + 1);
    } else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) {
      flags[a.slice(2)] = argv[i + 1];
      i++;
    } else {
      flags[a.slice(2)] = true;
    }
  }
  return { positional, flags };
}

const str = (v: string | boolean | undefined) =>
  typeof v === 'string' ? v : undefined;

const USAGE = `x — X CLI (read-only)

Usage: npm run x -- <command> [flags]

Commands:
  whoami                   The account this credential posts as (X bills ~US$0.01)
  posts [--count N]        The account's recent posts (X bills each one returned)
  count --file PATH        X's weighted length, links and price of a draft.
  count "TEXT"             Local and free: no call to X.

Publishing is MCP-only, behind a preview-and-confirm gate.
`;

async function main(): Promise<number> {
  const { positional, flags } = parseFlags(process.argv.slice(2));
  const cmd = positional[0];
  if (!cmd || cmd === 'help' || flags.help) {
    process.stdout.write(USAGE);
    return cmd ? 0 : 2;
  }

  switch (cmd) {
    case 'whoami': {
      const cfg = loadConfig();
      const a = await getCheckedAccount();
      process.stdout.write(
        [
          `account:     @${a.username}${a.name ? ` (${a.name})` : ''}`,
          `id:          ${a.id}`,
          `credential:  ${cfg.source}`,
          `renewal:     ${canRenew() ? 'refresh token' : 'none'}`,
          `guard:       ${cfg.expectedUsername ? `@${cfg.expectedUsername}` : 'none'}`,
        ].join('\n') + '\n',
      );
      return 0;
    }
    case 'posts': {
      const n = str(flags.count);
      const count = n ? Number(n) : 10;
      if (!Number.isInteger(count) || count < 1 || count > 100) {
        process.stderr.write('--count must be 1-100\n');
        return 2;
      }
      const posts = await listPosts(count);
      for (const p of posts) {
        const text = p.text.replace(/\s+/g, ' ').slice(0, 100);
        process.stdout.write(
          `${p.id}  ${p.createdAt ?? ''}  impressions ${p.metrics?.impressions ?? '?'}\n    ${text}\n`,
        );
      }
      if (!posts.length) process.stdout.write('No posts.\n');
      return 0;
    }
    case 'count': {
      const file = str(flags.file);
      const text = file ? readFileSync(file, 'utf8') : positional[1];
      if (text === undefined) {
        process.stderr.write('count needs --file PATH or the text in quotes\n');
        return 2;
      }
      const m = measure(text);
      process.stdout.write(
        [
          `length: ${m.length} of ${MAX_WEIGHTED_LENGTH}${m.length > MAX_WEIGHTED_LENGTH ? '  TOO LONG' : ''}`,
          `links:  ${m.links.length ? m.links.join(' ') : 'none'}`,
          `price:  ${formatUsd(m.priceUsd)}`,
        ].join('\n') + '\n',
      );
      return m.length > MAX_WEIGHTED_LENGTH ? 2 : 0;
    }
    default:
      process.stderr.write(`Unknown command: ${cmd}\n\n${USAGE}`);
      return 2;
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`x: ${msg}\n`);
    process.exit(err instanceof XApiError ? 3 : 1);
  });
