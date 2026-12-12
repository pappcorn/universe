#!/usr/bin/env node
// One-time OAuth setup: authorize YOUR OWN X app as the account that will post,
// and write the credential file the MCP server reads. Zero npm dependencies;
// Node 20+ built-ins only.
//
// Run this AFTER you created the app in console.x.com, set it to Read and
// write, registered the callback URL below, and loaded credits — the
// walkthrough is docs/setup-x.md.
//
// What this does:
//   1. Reads your app's Client ID (--client-id) and, for a confidential app,
//      its Client Secret (from a file, --client-secret-file, or
//      $X_CLIENT_SECRET — never from the command line, where it would land in
//      your shell history).
//   2. Listens on http://127.0.0.1:<port>/callback. X only redirects to
//      callback URLs registered on the app, exactly, so the port is FIXED
//      (default 8920) and must match what you registered.
//   3. Prints the consent URL (OAuth 2.0 Authorization Code with PKCE). Open
//      it in a browser logged in as the account that will post, and approve.
//   4. Exchanges the code at once (X's codes last 30 seconds), then asks X
//      which account approved. With --username, any other account is refused
//      and NOTHING is written.
//   5. Writes the credential file (chmod 600). No token or secret is printed.

import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';

// Must match the defaults in src/config.ts.
const API_URL = (process.env.X_API_URL || 'https://api.x.com').replace(
  /\/+$/,
  '',
);
const AUTHORIZE_URL =
  process.env.X_AUTHORIZE_URL || 'https://x.com/i/oauth2/authorize';
const DEFAULT_OUT = `${homedir()}/.config/pappcorn/x-mcp/credentials.json`;
const DEFAULT_PORT = 8920;
// tweet.write     publish posts.
// tweet.read      read posts; X requires it alongside tweet.write.
// users.read      know which account this is (GET /2/users/me).
// offline.access  a refresh token, so the connector renews on its own instead
//                 of dying after two hours.
const DEFAULT_SCOPES = [
  'tweet.read',
  'tweet.write',
  'users.read',
  'offline.access',
];
const TIMEOUT_MS = 15 * 60 * 1000;

function fail(msg, code = 1) {
  process.stderr.write(`x-setup: ${msg}\n`);
  process.exit(code);
}

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq !== -1) flags[a.slice(2, eq)] = a.slice(eq + 1);
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) {
      flags[a.slice(2)] = argv[i + 1];
      i++;
    } else flags[a.slice(2)] = true;
  }
  return flags;
}

const pretty = (p) => p.replace(homedir(), '~');
const expand = (p) => (p.startsWith('~/') ? `${homedir()}${p.slice(1)}` : p);
const b64url = (buf) =>
  buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

const USAGE = `Usage: pappcorn-x-setup --client-id <id> [--client-secret-file <path>]
       --username <handle> [--port ${DEFAULT_PORT}] [--out ${pretty(DEFAULT_OUT)}]
       [--scopes "${DEFAULT_SCOPES.join(' ')}"]

Authorizes your own X app as the account that will post and writes the
credential file the connector reads (chmod 600).

  --client-id           REQUIRED (or $X_CLIENT_ID). OAuth 2.0 Client ID, from the
                        app's keys in console.x.com.
  --client-secret-file  A file holding ONLY the OAuth 2.0 Client Secret (or set
                        $X_CLIENT_SECRET). Needed for a confidential app (Web App,
                        Automated App or bot), which is what docs/setup-x.md makes.
                        Never pass the secret itself on the command line.
  --username            The handle that must approve, e.g. thepappcorn. Any other
                        account is refused and nothing is written. Strongly
                        recommended. Either way, the connector then refuses to
                        post as any account but the one that approved.
  --port                Local callback port. Default ${DEFAULT_PORT}. The callback URL
                        http://127.0.0.1:<port>/callback must be registered on the
                        app, exactly.
  --out                 Where to write the credential. Default: the path the
                        connector reads ($X_MCP_CREDENTIALS, else the path above).
  --scopes              Space-separated OAuth scopes. Default:
                        ${DEFAULT_SCOPES.join(' ')}

Walkthrough: docs/setup-x.md
`;

const flags = parseFlags(process.argv.slice(2));
if (flags.help || flags.h) {
  process.stdout.write(USAGE);
  process.exit(0);
}

const clientId =
  (typeof flags['client-id'] === 'string' && flags['client-id']) ||
  process.env.X_CLIENT_ID;
if (!clientId) {
  process.stderr.write(USAGE);
  process.exit(2);
}
if (typeof flags['client-secret'] === 'string') {
  fail(
    '--client-secret is not accepted: a secret on the command line ends up in your shell ' +
      'history. Put it in a file and pass --client-secret-file, or set $X_CLIENT_SECRET.',
  );
}

let clientSecret = process.env.X_CLIENT_SECRET || undefined;
if (typeof flags['client-secret-file'] === 'string') {
  const path = expand(flags['client-secret-file']);
  try {
    clientSecret = readFileSync(path, 'utf8').trim();
  } catch {
    fail(`cannot read the client secret file ${path}`);
  }
}

let expectedUsername;
if (typeof flags.username === 'string') {
  expectedUsername = flags.username.trim().replace(/^@/, '');
  if (!/^[A-Za-z0-9_]{1,15}$/.test(expectedUsername))
    fail(`--username "${flags.username}" is not an X handle`);
}

const port = flags.port ? Number(flags.port) : DEFAULT_PORT;
if (!Number.isInteger(port) || port < 1 || port > 65535)
  fail(`invalid --port ${flags.port}`);
// Same resolution as the connector, so setup writes where it will read.
const outPath = expand(
  typeof flags.out === 'string'
    ? flags.out
    : process.env.X_MCP_CREDENTIALS || DEFAULT_OUT,
);
const scopes =
  typeof flags.scopes === 'string'
    ? flags.scopes.split(/[\s,]+/).filter(Boolean)
    : DEFAULT_SCOPES;

const redirectUri = `http://127.0.0.1:${port}/callback`;
const state = b64url(randomBytes(16));
const verifier = b64url(randomBytes(48));
const challenge = b64url(createHash('sha256').update(verifier).digest());

const authUrl = new URL(AUTHORIZE_URL);
authUrl.searchParams.set('response_type', 'code');
authUrl.searchParams.set('client_id', clientId);
authUrl.searchParams.set('redirect_uri', redirectUri);
authUrl.searchParams.set('scope', scopes.join(' '));
authUrl.searchParams.set('state', state);
authUrl.searchParams.set('code_challenge', challenge);
authUrl.searchParams.set('code_challenge_method', 'S256');
authUrl.search = authUrl.searchParams.toString().replace(/\+/g, '%20');

const escapeHtml = (s) =>
  s.replace(
    /[<>&"]/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c],
  );

let settled = false;
const server = createServer(onRequest);
const timer = setTimeout(() => {
  server.close();
  fail(
    'timed out waiting for the X redirect. Re-run and finish the consent screen.',
  );
}, TIMEOUT_MS);

async function onRequest(req, res) {
  const url = new URL(req.url, redirectUri);
  if (url.pathname !== '/callback') {
    res.writeHead(404).end();
    return;
  }
  const finish = (html) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<html><body style="font-family:sans-serif">${html}</body></html>`);
  };
  if (url.searchParams.get('state') !== state) {
    finish('<h3>State mismatch. Ignore this window and re-run the setup.</h3>');
    return; // a stray request; keep waiting
  }
  if (settled) {
    finish('<h3>Already handled. You can close this tab.</h3>');
    return;
  }
  const oauthError = url.searchParams.get('error');
  if (oauthError) {
    settled = true;
    finish(
      `<h3>X returned: ${escapeHtml(oauthError)}. You can close this tab.</h3>`,
    );
    clearTimeout(timer);
    server.close();
    const desc = url.searchParams.get('error_description') || '';
    fail(`X returned an OAuth error: ${oauthError}${desc ? ` (${desc})` : ''}`);
  }
  const code = url.searchParams.get('code');
  if (!code) {
    finish('<h3>No code in the redirect. Re-run the setup.</h3>');
    return;
  }
  settled = true;
  clearTimeout(timer);
  try {
    const result = await exchangeAndWrite(code);
    finish(
      `<h3>Authorized as @${escapeHtml(result.username)}. You can close this tab and return to the terminal.</h3>`,
    );
    server.close();
    process.stdout.write(result.report);
    process.exit(0);
  } catch (err) {
    finish(
      '<h3>The setup failed. Read the terminal for why. Nothing was written.</h3>',
    );
    server.close();
    fail(err.message || String(err));
  }
}

server.on('error', (err) => {
  clearTimeout(timer);
  fail(
    `cannot listen on 127.0.0.1:${port} (${err.code || err.message}). Is another program ` +
      'using it? Free the port, or register another callback URL and pass --port.',
  );
});
// Loopback only, never a public interface. The URL is printed once the port
// is listening, so a fast approval never finds nothing there.
server.listen(port, '127.0.0.1', () =>
  process.stdout.write(
    '\n== Authorize your X app for the account that will post ==\n\n' +
      `Callback URL (must be registered on the app in console.x.com, exactly): ${redirectUri}\n\n` +
      `1. OPEN THIS URL in a browser on THIS machine, logged in to X as ${
        expectedUsername ? `@${expectedUsername}` : 'the account that will post'
      }:\n\n` +
      `${authUrl.toString()}\n\n` +
      '   Check the account shown on the consent screen. If the browser is logged in to\n' +
      '   another account, switch accounts in X first, or use a private window.\n\n' +
      `2. Approve. X redirects to ${redirectUri}, and this script catches it. X's\n` +
      '   authorization code lasts 30 seconds, so approve on this machine, not on a phone.\n\n' +
      `Waiting (timeout ${TIMEOUT_MS / 60000} min)...\n`,
  ),
);

// Only X's named error fields, never the raw body, which could echo back what
// was submitted (such as the authorization code).
async function errorDetail(res) {
  try {
    const b = await res.json();
    const parts = [b.error, b.error_description, b.title, b.detail].filter(
      (x) => typeof x === 'string',
    );
    return parts.length ? `: ${parts.join(' — ').slice(0, 500)}` : '';
  } catch {
    return '';
  }
}

async function exchangeAndWrite(code) {
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
  if (clientSecret) {
    headers.Authorization = `Basic ${Buffer.from(
      `${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`,
    ).toString('base64')}`;
  } else {
    form.set('client_id', clientId);
  }
  const res = await fetch(`${API_URL}/2/oauth2/token`, {
    method: 'POST',
    headers,
    body: form,
  });
  if (!res.ok) {
    throw new Error(
      `token exchange failed (HTTP ${res.status})${await errorDetail(res)}\n` +
        'Usual causes: the callback URL registered on the app does not match ' +
        `${redirectUri} exactly, the Client Secret is wrong (or missing for a confidential ` +
        "app), or the code expired (X's last 30 seconds).",
    );
  }
  const tokens = await res.json();
  const now = Math.floor(Date.now() / 1000);

  // Which account approved? Billed by X as one user read (about US$0.01).
  const meRes = await fetch(`${API_URL}/2/users/me?user.fields=name,username`, {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  if (!meRes.ok) {
    throw new Error(
      `could not read which account approved (HTTP ${meRes.status})${await errorDetail(meRes)}. ` +
        'NOTHING WAS WRITTEN. If X says the app has no credits, load them in console.x.com ' +
        'and run the setup again.',
    );
  }
  const me = (await meRes.json()).data || {};
  if (!me.id || !me.username) {
    throw new Error(
      'X did not say which account approved. NOTHING WAS WRITTEN.',
    );
  }
  if (
    expectedUsername &&
    me.username.toLowerCase() !== expectedUsername.toLowerCase()
  ) {
    throw new Error(
      `the account that approved is @${me.username}, not @${expectedUsername}. NOTHING WAS ` +
        `WRITTEN. Log in to X as @${expectedUsername} (a private window helps) and run the ` +
        `setup again. To remove the access you just gave, open X as @${me.username} → ` +
        'Settings → Security and account access → Apps and sessions → Connected apps.',
    );
  }

  const granted = (tokens.scope || '').split(/[\s,]+/).filter(Boolean);
  const missing = scopes.filter((s) => granted.length && !granted.includes(s));

  const cred = {
    client_id: clientId,
    ...(clientSecret ? { client_secret: clientSecret } : {}),
    access_token: tokens.access_token,
    access_token_expires_at: now + (tokens.expires_in || 7200),
    ...(tokens.refresh_token ? { refresh_token: tokens.refresh_token } : {}),
    scope: tokens.scope || scopes.join(' '),
    user_id: me.id,
    username: me.username,
  };

  mkdirSync(dirname(outPath), { recursive: true, mode: 0o700 });
  writeFileSync(outPath, `${JSON.stringify(cred, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(outPath, 0o600);
  } catch {
    // best-effort
  }

  return {
    username: me.username,
    report:
      `\nAccount:       @${me.username}${me.name ? ` (${me.name})` : ''}, id ${me.id}\n` +
      (cred.refresh_token
        ? 'Refresh token: yes — the connector renews on its own.\n'
        : 'Refresh token: NOT issued (offline.access missing). The credential dies in two hours.\n') +
      (missing.length
        ? `\nWARNING: X did not grant: ${missing.join(' ')}. Some tools will fail.\n`
        : '') +
      `\nWrote ${pretty(outPath)} (chmod 600). No token or secret was printed.\n` +
      'The connector refuses to post as any account other than the one above.\n\n' +
      'NEXT STEPS:\n' +
      '  1. Restart your assistant and ask for x_whoami: it should name the account above.\n' +
      '  2. Keep the credential file private. Anyone holding it can post as this account.\n',
  };
}
