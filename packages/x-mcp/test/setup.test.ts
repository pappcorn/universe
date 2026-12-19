// The setup script end to end, against a fake X on loopback. What must hold:
//   1. The consent URL is OAuth 2.0 with PKCE (S256), the right scopes, and
//      the exact registered callback.
//   2. The code is exchanged with the verifier that matches the challenge,
//      and the secret travels as HTTP Basic, never in the form.
//   3. When the wrong account approves, NOTHING is written.
//   4. The right account gets a chmod 600 file, and nothing secret is printed.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { tempDir } from './helpers';

const SCRIPT = join(__dirname, '..', 'scripts', 'setup.mjs');

// The script runs as a plain program, not as part of this test run: the test
// runner's context variable would make Node treat it as a test file.
const { NODE_TEST_CONTEXT: _ctx, ...ENV } = process.env;
const files = tempDir();
after(files.cleanup);

interface Seen {
  tokenForm?: URLSearchParams;
  tokenAuth?: string;
}

async function fakeX(
  username: string,
): Promise<{ url: string; seen: Seen; server: Server }> {
  const seen: Seen = {};
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/2/oauth2/token') {
        seen.tokenForm = new URLSearchParams(body);
        seen.tokenAuth = req.headers.authorization;
        res.end(
          JSON.stringify({
            access_token: 'AT-SECRET',
            refresh_token: 'RT-SECRET',
            expires_in: 7200,
            scope: 'tweet.read tweet.write users.read offline.access',
          }),
        );
        return;
      }
      if (req.url?.startsWith('/2/users/me')) {
        res.end(JSON.stringify({ data: { id: '42', username, name: 'Acct' } }));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, seen, server };
}

function freePort(): Promise<number> {
  return new Promise((r) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => r(port));
    });
  });
}

async function runSetup(approver: string, expected: string) {
  const x = await fakeX(approver);
  const port = await freePort();
  const out = join(
    files.dir,
    `cred-${Math.random().toString(36).slice(2)}.json`,
  );
  const secretFile = join(files.dir, 'secret.txt');
  writeFileSync(secretFile, 'CLIENT-SECRET\n');
  const child = spawn(
    process.execPath,
    [
      SCRIPT,
      '--client-id',
      'CID',
      '--client-secret-file',
      secretFile,
      '--username',
      expected,
      '--port',
      String(port),
      '--out',
      out,
    ],
    {
      env: {
        ...ENV,
        X_API_URL: x.url,
        X_AUTHORIZE_URL: 'https://x.example/authorize',
      },
    },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  const exited = new Promise<number>((r) =>
    child.on('exit', (c) => r(c ?? -1)),
  );

  // Wait for the consent URL, then play the browser's redirect.
  const authUrl = await new Promise<URL>((resolve, reject) => {
    const t = setInterval(() => {
      const m = /(https:\/\/x\.example\/authorize\S+)/.exec(stdout);
      if (m) {
        clearInterval(t);
        resolve(new URL(m[1]));
      }
    }, 20);
    void exited.then(() => {
      clearInterval(t);
      reject(new Error(`setup exited early: ${stderr}`));
    });
  });
  const state = authUrl.searchParams.get('state') as string;
  await fetch(`http://127.0.0.1:${port}/callback?state=${state}&code=THE-CODE`);
  const code = await exited;
  x.server.close();
  return { code, stdout, stderr, out, authUrl, seen: x.seen };
}

describe('pappcorn-x-setup', () => {
  it('authorizes with PKCE and writes a private credential for the right account', async () => {
    const r = await runSetup('ExampleCorp', 'examplecorp');
    assert.equal(r.code, 0, r.stderr);

    const q = r.authUrl.searchParams;
    assert.equal(q.get('response_type'), 'code');
    assert.equal(q.get('client_id'), 'CID');
    assert.match(
      q.get('redirect_uri') as string,
      /^http:\/\/127\.0\.0\.1:\d+\/callback$/,
    );
    assert.equal(
      q.get('scope'),
      'tweet.read tweet.write users.read offline.access',
    );
    assert.equal(q.get('code_challenge_method'), 'S256');

    const form = r.seen.tokenForm as URLSearchParams;
    assert.equal(form.get('code'), 'THE-CODE');
    const verifier = form.get('code_verifier') as string;
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    assert.equal(
      q.get('code_challenge'),
      challenge,
      'the verifier matches the challenge',
    );
    assert.equal(form.get('client_secret'), null);
    assert.equal(
      r.seen.tokenAuth,
      `Basic ${Buffer.from('CID:CLIENT-SECRET').toString('base64')}`,
    );

    const cred = JSON.parse(readFileSync(r.out, 'utf8'));
    assert.equal(cred.refresh_token, 'RT-SECRET');
    assert.equal(cred.username, 'ExampleCorp');
    assert.equal(cred.user_id, '42');
    assert.equal(statSync(r.out).mode & 0o777, 0o600);

    for (const secret of [
      'AT-SECRET',
      'RT-SECRET',
      'CLIENT-SECRET',
      'THE-CODE',
    ])
      assert.ok(
        !(r.stdout + r.stderr).includes(secret),
        `${secret} was printed`,
      );
  });

  it('writes nothing when another account approves', async () => {
    const r = await runSetup('personalaccount', 'examplecorp');
    assert.notEqual(r.code, 0);
    assert.match(
      r.stderr,
      /approved is @personalaccount, not @examplecorp\. NOTHING WAS\s+WRITTEN/,
    );
    assert.equal(existsSync(r.out), false);
  });

  it('refuses a secret on the command line', async () => {
    const child = spawn(
      process.execPath,
      [SCRIPT, '--client-id', 'C', '--client-secret', 'S'],
      {
        env: ENV,
      },
    );
    let err = '';
    child.stderr.on('data', (d) => (err += d));
    const code = await new Promise<number>((r) =>
      child.on('exit', (c) => r(c ?? -1)),
    );
    assert.equal(code, 1);
    assert.match(err, /--client-secret is not accepted/);
  });
});
