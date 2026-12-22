// drive_upload: the two-phase gate, the local-file guards, and the resumable
// upload sequence. Fetch is mocked; files live in a temp dir.
//
//   npm test          (from packages/gsheets-mcp)

import assert from 'node:assert/strict';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';

const root = mkdtempSync(join(tmpdir(), 'gsheets-upload-'));
const logDir = join(root, 'log');
const work = join(root, 'work');
mkdirSync(work, { recursive: true });
after(() => rmSync(root, { recursive: true, force: true }));

process.env.GSHEETS_CLIENT_ID = 'test-client';
process.env.GSHEETS_CLIENT_SECRET = 'test-secret';
process.env.GSHEETS_REFRESH_TOKEN = 'test-refresh';
process.env.GSHEETS_MCP_LOG_DIR = logDir;

const FOLDER = '1AbCdEfGhIjKlMnOpQrStUvWxYz';
const FOLDER_URL = `https://drive.google.com/drive/folders/${FOLDER}`;
const SUB_ID = 'SUBFOLDERID12345';
const SESSION_URL = 'https://www.googleapis.com/upload-session/abc';
let sessionUrl = SESSION_URL;

// ── The pretend Drive ─────────────────────────────────────────────────────────
interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: unknown;
}
let calls: Call[] = [];
let folderMime = 'application/vnd.google-apps.folder';
let existingSub: { id: string; name: string } | null = null;
let nextId = 1;
/** Files in the pretend Drive: folder id → what has been uploaded into it. */
let stored: Record<string, Array<{ id: string; name: string }>> = {};
let pending: { name: string; parent: string } | null = null;
/** Name of a file whose upload the pretend Drive rejects. */
let failOn: string | null = null;

const realFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = realFetch;
});

globalThis.fetch = (async (
  url: string | URL,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
) => {
  const u = String(url);
  const json = (o: unknown, headers: Record<string, string> = {}) => ({
    ok: true,
    status: 200,
    json: async () => o,
    text: async () => JSON.stringify(o),
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
  });
  if (u.includes('oauth2.googleapis.com/token')) {
    return json({ access_token: 'test-access', expires_in: 3600 });
  }
  calls.push({
    method: init.method ?? 'GET',
    url: u,
    headers: init.headers ?? {},
    body: init.body,
  });
  const method = init.method ?? 'GET';
  if (u.startsWith('https://www.googleapis.com/upload/drive/v3/files')) {
    const meta = JSON.parse(init.body as string) as {
      name: string;
      parents: string[];
    };
    if (meta.name === failOn) {
      return {
        ...json({ error: { message: 'backend error' } }),
        ok: false,
        status: 500,
      };
    }
    pending = { name: meta.name, parent: meta.parents[0] };
    return json({}, { location: sessionUrl });
  }
  if (u === SESSION_URL) {
    const n = nextId++;
    if (pending) {
      (stored[pending.parent] ??= []).push({
        id: `FILE${n}`,
        name: pending.name,
      });
    }
    return json({
      id: `FILE${n}`,
      name: `uploaded-${n}`,
      webViewLink: `https://drive.google.com/file/d/FILE${n}/view`,
    });
  }
  if (
    method === 'POST' &&
    u.startsWith('https://www.googleapis.com/drive/v3/files')
  ) {
    const b = JSON.parse(init.body as string) as { name: string };
    return json({
      id: SUB_ID,
      name: b.name,
      mimeType: 'application/vnd.google-apps.folder',
      webViewLink: `https://drive.google.com/drive/folders/${SUB_ID}`,
    });
  }
  if (u.includes(`/files/${FOLDER}?`)) {
    return json({
      id: FOLDER,
      name: 'Solicitudes al Hub',
      mimeType: folderMime,
      webViewLink: FOLDER_URL,
    });
  }
  if (u.includes('/files?') && u.includes('q=')) {
    const q = new URL(u).searchParams.get('q') ?? '';
    if (!q.includes('mimeType=')) {
      const parent = /^'([^']+)' in parents/.exec(q)?.[1] ?? '';
      return json({
        files: (stored[parent] ?? []).filter((f) =>
          q.includes(`name='${f.name}'`),
        ),
      });
    }
    return json({
      files: existingSub
        ? [
            {
              id: existingSub.id,
              name: existingSub.name,
              mimeType: 'application/vnd.google-apps.folder',
              webViewLink: `https://drive.google.com/drive/folders/${existingSub.id}`,
            },
          ]
        : [],
    });
  }
  throw new Error(`unexpected fetch in test: ${u}`);
}) as unknown as typeof fetch;

type Handler = (
  args: Record<string, unknown>,
) => Promise<{ content: Array<{ text: string }> }>;
const handlers: Record<string, Handler> = {};
// Loaded lazily so core.ts reads GSHEETS_MCP_LOG_DIR after it is set above
// (static imports are hoisted and would resolve the log path first).
before(async () => {
  const { registerTools } = await import('../src/tools');
  registerTools({
    registerTool: (name: string, _cfg: unknown, fn: Handler) => {
      handlers[name] = fn;
    },
  } as never);
});

const upload = async (args: Record<string, unknown>): Promise<string> =>
  (await handlers.drive_upload(args)).content[0].text;

const tokenIn = (text: string): string => {
  const m = /confirm_token: ([a-f0-9]+)/.exec(text);
  assert.ok(m, 'expected a confirm_token');
  return m[1];
};

const writes = () =>
  calls.filter(
    (c) =>
      c.method !== 'GET' ||
      c.url.startsWith('https://www.googleapis.com/upload'),
  );

let zip: string;
let png: string;
beforeEach(() => {
  calls = [];
  folderMime = 'application/vnd.google-apps.folder';
  existingSub = null;
  nextId = 1;
  stored = {};
  pending = null;
  failOn = null;
  sessionUrl = SESSION_URL;
  zip = join(work, 'entrega.zip');
  png = join(work, 'logo.png');
  writeFileSync(zip, 'PK-fake-zip-bytes');
  writeFileSync(png, 'fake-png');
});

describe('drive_upload — the gate', () => {
  it('phase 1 writes nothing and returns a token', async () => {
    const out = await upload({ files: [zip, png], folder: FOLDER_URL });
    assert.match(out, /^PREVIEW — drive_upload/);
    assert.match(
      out,
      /destination: Solicitudes al Hub {2}https:\/\/drive\.google\.com/,
    );
    assert.match(out, /entrega\.zip {2}17 B {2}application\/zip/);
    assert.match(out, /logo\.png {2}8 B {2}image\/png/);
    assert.ok(tokenIn(out));
    assert.equal(writes().length, 0);
  });

  it('a wrong token writes nothing and issues a fresh one', async () => {
    const out = await upload({
      files: [zip],
      folder: FOLDER,
      confirm_token: 'deadbeefdeadbeef',
    });
    assert.match(out, /^REFUSED/);
    assert.match(out, /new confirm_token: [a-f0-9]+/);
    assert.equal(writes().length, 0);
  });

  it('a changed file invalidates the token', async () => {
    const token = tokenIn(await upload({ files: [zip], folder: FOLDER }));
    writeFileSync(zip, 'PK-fake-zip-bytes-now-longer');
    const out = await upload({
      files: [zip],
      folder: FOLDER,
      confirm_token: token,
    });
    assert.match(out, /^REFUSED/);
    assert.equal(writes().length, 0);
  });

  it('a touched file (same size, new mtime) invalidates the token too', async () => {
    const token = tokenIn(await upload({ files: [zip], folder: FOLDER }));
    const later = new Date(Date.now() + 60_000);
    utimesSync(zip, later, later);
    const out = await upload({
      files: [zip],
      folder: FOLDER,
      confirm_token: token,
    });
    assert.match(out, /^REFUSED/);
  });

  it('one yes uploads once: replaying the token is refused', async () => {
    const token = tokenIn(await upload({ files: [zip], folder: FOLDER }));
    const args = { files: [zip], folder: FOLDER, confirm_token: token };
    assert.match(await upload(args), /^UPLOADED/);
    calls = [];
    assert.match(await upload(args), /^REFUSED/);
    assert.equal(writes().length, 0);
  });

  it('the preview says when a file with that name is already there', async () => {
    stored[FOLDER] = [{ id: 'OLD1', name: 'entrega.zip' }];
    const out = await upload({ files: [zip, png], folder: FOLDER });
    assert.match(out, /entrega\.zip .*already there; this adds another copy/);
    assert.doesNotMatch(out, /logo\.png .*already there/);
  });

  it('a folder URL variant resolves to the same token as the bare id', async () => {
    const a = tokenIn(await upload({ files: [zip], folder: FOLDER }));
    const b = tokenIn(
      await upload({
        files: [zip],
        folder: `https://drive.google.com/drive/u/0/folders/${FOLDER}?usp=sharing`,
      }),
    );
    assert.equal(a, b);
  });

  it('errors when the destination is not a folder', async () => {
    folderMime = 'application/pdf';
    const out = await upload({ files: [zip], folder: FOLDER });
    assert.match(out, /^ERROR: .*is not a Drive folder/);
    assert.equal(writes().length, 0);
  });
});

describe('drive_upload — local file guards', () => {
  it('refuses a relative path', async () => {
    const out = await upload({ files: ['entrega.zip'], folder: FOLDER });
    assert.match(out, /^ERROR: .*not an absolute path/);
  });

  it('refuses a path through a hidden directory', async () => {
    const hidden = join(work, '.ssh');
    mkdirSync(hidden, { recursive: true });
    const f = join(hidden, 'notes.txt');
    writeFileSync(f, 'x');
    const out = await upload({ files: [f], folder: FOLDER });
    assert.match(out, /^ERROR: .*hidden/);
    assert.equal(calls.length, 0, 'no network call before the guard');
  });

  it('refuses a hidden file', async () => {
    const f = join(work, '.env');
    writeFileSync(f, 'SECRET=1');
    const out = await upload({ files: [f], folder: FOLDER });
    assert.match(out, /^ERROR: .*hidden/);
  });

  it('refuses a symlink that points into a hidden directory', async () => {
    const { symlinkSync } = await import('node:fs');
    const hidden = join(work, '.keys');
    mkdirSync(hidden, { recursive: true });
    writeFileSync(join(hidden, 'a.txt'), 'x');
    const link = join(work, 'innocent.txt');
    symlinkSync(join(hidden, 'a.txt'), link);
    const out = await upload({ files: [link], folder: FOLDER });
    assert.match(out, /^ERROR: .*hidden/);
  });

  for (const name of [
    'server.pem',
    'private.KEY',
    'cert.p12',
    'cert.pfx',
    'id_rsa',
    'id_rsa.pub',
    'id_ed25519',
    'credentials.json',
    'credentials-prod.json',
    'my-service-account-key.json',
    'token.json',
    'token-refresh.json',
    'client_secret_123-abc.apps.googleusercontent.com.json',
    'my-project-4f3a2b1c0d9e.json',
    'AuthKey_ABC123.p8',
    'server.ppk',
    'release.jks',
    'release.keystore',
    'claves.kdbx',
    'secrets.gpg',
    'terraform.tfstate',
    'terraform.tfstate.backup',
  ]) {
    it(`refuses the secret-looking name ${name}`, async () => {
      const f = join(work, name);
      writeFileSync(f, 'x');
      const out = await upload({ files: [f], folder: FOLDER });
      assert.match(out, /^ERROR: .*key or credential/);
    });
  }

  for (const name of ['reporte-2026.json', 'datos-4f3a2b.json']) {
    it(`accepts the ordinary name ${name}`, async () => {
      const f = join(work, name);
      writeFileSync(f, '{}');
      const out = await upload({ files: [f], folder: FOLDER });
      assert.match(out, /^PREVIEW/);
    });
  }

  for (const variable of [
    'GSHEETS_SERVICE_ACCOUNT_KEY',
    'GSHEETS_MCP_CREDENTIALS',
    'GOOGLE_APPLICATION_CREDENTIALS',
  ]) {
    it(`refuses the file ${variable} points at, whatever its name`, async () => {
      const key = join(work, 'innocent-name.json');
      const hard = join(work, 'hard-link.json');
      writeFileSync(key, '{}');
      rmSync(hard, { force: true });
      linkSync(key, hard);
      // Loaded before the variable is set: with the OAuth variables above, a
      // service-account key on top would be refused as ambiguous.
      await upload({ files: [zip], folder: FOLDER });
      calls = [];
      const previous = process.env[variable];
      process.env[variable] = key;
      try {
        for (const f of [key, hard]) {
          const out = await upload({ files: [f], folder: FOLDER });
          assert.match(out, /^ERROR: .*credential file this connector/);
        }
        assert.equal(calls.length, 0, 'no network call before the guard');
      } finally {
        if (previous === undefined) delete process.env[variable];
        else process.env[variable] = previous;
      }
    });
  }

  it('refuses a directory', async () => {
    const d = join(work, 'carpeta');
    mkdirSync(d, { recursive: true });
    const out = await upload({ files: [d], folder: FOLDER });
    assert.match(out, /^ERROR: .*not a regular file/);
  });

  it('refuses a missing file', async () => {
    const out = await upload({
      files: [join(work, 'nope.zip')],
      folder: FOLDER,
    });
    assert.match(out, /^ERROR: .*does not exist/);
  });

  it('refuses a file over 100 MB', async () => {
    const big = join(work, 'big.zip');
    writeFileSync(big, '');
    truncateSync(big, 101 * 1024 * 1024);
    const out = await upload({ files: [big], folder: FOLDER });
    assert.match(out, /^ERROR: .*limit is 100\.0 MB per file/);
  });

  it('refuses more than 200 MB in total', async () => {
    const paths = ['a', 'b', 'c'].map((n) => {
      const p = join(work, `${n}.mp4`);
      writeFileSync(p, '');
      truncateSync(p, 90 * 1024 * 1024);
      return p;
    });
    const out = await upload({ files: paths, folder: FOLDER });
    assert.match(out, /^ERROR: .*per call/);
  });

  it('refuses more than 20 files', async () => {
    const out = await upload({
      files: Array.from({ length: 21 }, () => zip),
      folder: FOLDER,
    });
    assert.match(out, /^ERROR: .*between 1 and 20/);
  });

  it('falls back to octet-stream for an unknown extension', async () => {
    const f = join(work, 'datos.xyz');
    writeFileSync(f, 'x');
    const out = await upload({ files: [f], folder: FOLDER });
    assert.match(out, /datos\.xyz {2}1 B {2}application\/octet-stream/);
  });
});

describe('drive_upload — phase 2', () => {
  it('opens a resumable session with metadata, then PUTs the bytes to its Location', async () => {
    const token = tokenIn(await upload({ files: [zip], folder: FOLDER }));
    calls = [];
    const out = await upload({
      files: [zip],
      folder: FOLDER,
      confirm_token: token,
    });

    const w = writes();
    assert.equal(w.length, 2, 'one session start and one byte PUT');
    const [start, put] = w;
    assert.equal(start.method, 'POST');
    assert.match(start.url, /upload\/drive\/v3\/files\?/);
    assert.match(start.url, /uploadType=resumable/);
    assert.match(start.url, /supportsAllDrives=true/);
    assert.deepEqual(JSON.parse(start.body as string), {
      name: 'entrega.zip',
      parents: [FOLDER],
    });
    assert.equal(start.headers['X-Upload-Content-Type'], 'application/zip');
    assert.equal(start.headers['X-Upload-Content-Length'], '17');
    assert.equal(put.method, 'PUT');
    assert.equal(put.url, SESSION_URL);
    assert.equal(
      Buffer.from(put.body as Uint8Array).toString(),
      readFileSync(zip, 'utf8'),
    );

    assert.match(out, /^UPLOADED — 1 file/);
    assert.ok(out.split('\n').includes(`folder: ${FOLDER_URL}`));
    assert.match(
      out,
      /id: FILE1 {2}link: https:\/\/drive\.google\.com\/file\/d\/FILE1\/view/,
    );
  });

  it('creates the subfolder when it does not exist and uploads into it', async () => {
    const preview = await upload({
      files: [zip, png],
      folder: FOLDER,
      subfolder: 'Pedido 42',
    });
    assert.match(preview, /subfolder: "Pedido 42" will be created/);
    calls = [];
    const out = await upload({
      files: [zip, png],
      folder: FOLDER,
      subfolder: 'Pedido 42',
      confirm_token: tokenIn(preview),
    });
    const create = calls.find(
      (c) =>
        c.method === 'POST' &&
        !c.url.includes('/upload/') &&
        c.url.includes('/drive/v3/files?'),
    );
    assert.ok(create, 'the subfolder was created');
    assert.deepEqual(JSON.parse(create.body as string), {
      name: 'Pedido 42',
      mimeType: 'application/vnd.google-apps.folder',
      parents: [FOLDER],
    });
    const starts = calls.filter((c) => c.url.includes('/upload/drive/v3/'));
    assert.equal(starts.length, 2);
    for (const s of starts) {
      assert.deepEqual(
        (JSON.parse(s.body as string) as { parents: string[] }).parents,
        [SUB_ID],
      );
    }
    assert.match(
      out,
      new RegExp(
        `^folder: https://drive\\.google\\.com/drive/folders/${SUB_ID}$`,
        'm',
      ),
    );
  });

  it('reuses an existing subfolder instead of creating one', async () => {
    existingSub = { id: 'EXISTINGSUB12345', name: "Pedido 42's" };
    const preview = await upload({
      files: [zip],
      folder: FOLDER,
      subfolder: "Pedido 42's",
    });
    assert.match(preview, /already exists there and will be reused/);
    const lookup = calls.find((c) => c.url.includes('q='));
    assert.ok(lookup);
    const q = new URL(lookup.url).searchParams.get('q');
    assert.equal(
      q,
      `'${FOLDER}' in parents and mimeType='application/vnd.google-apps.folder' and name='Pedido 42\\'s' and trashed=false`,
    );
    calls = [];
    const out = await upload({
      files: [zip],
      folder: FOLDER,
      subfolder: "Pedido 42's",
      confirm_token: tokenIn(preview),
    });
    assert.equal(
      calls.filter(
        (c) =>
          c.method === 'POST' &&
          !c.url.includes('/upload/') &&
          c.url.includes('/drive/v3/files?'),
      ).length,
      0,
      'no folder created',
    );
    const start = calls.find((c) => c.url.includes('/upload/drive/v3/'));
    assert.deepEqual(
      (JSON.parse(start?.body as string) as { parents: string[] }).parents,
      ['EXISTINGSUB12345'],
    );
    assert.match(
      out,
      /^folder: https:\/\/drive\.google\.com\/drive\/folders\/EXISTINGSUB12345$/m,
    );
  });

  it('a partial upload lists what is left, and its token is spent', async () => {
    failOn = 'logo.png';
    const token = tokenIn(await upload({ files: [zip, png], folder: FOLDER }));
    const args = { files: [zip, png], folder: FOLDER, confirm_token: token };
    const out = await upload(args);
    assert.match(out, /^PARTIAL — 1 of 2 uploaded/);
    const left = out.slice(out.indexOf('Still to upload:'));
    assert.match(left, /logo\.png/);
    assert.doesNotMatch(left, /entrega\.zip/);
    failOn = null;
    calls = [];
    assert.match(await upload(args), /^REFUSED/);
    assert.equal(writes().length, 0, 'no duplicate of the first file');
  });

  for (const url of [
    'https://upload.example.test/session/abc',
    'https://googleapis.com.example.test/session/abc',
    'http://www.googleapis.com/upload-session/abc',
  ]) {
    it(`never sends the file or the token to ${url}`, async () => {
      const token = tokenIn(await upload({ files: [zip], folder: FOLDER }));
      sessionUrl = url;
      const out = await upload({
        files: [zip],
        folder: FOLDER,
        confirm_token: token,
      });
      assert.match(out, /^PARTIAL — 0 of 1 uploaded/);
      assert.match(out, /not on googleapis\.com/);
      assert.equal(calls.filter((c) => c.method === 'PUT').length, 0);
    });
  }

  it('says so when the audit log cannot be written', async () => {
    const log = join(logDir, 'writes.jsonl');
    rmSync(log, { recursive: true, force: true });
    mkdirSync(log, { recursive: true }); // a directory in the log's place
    try {
      const token = tokenIn(await upload({ files: [zip], folder: FOLDER }));
      const out = await upload({
        files: [zip],
        folder: FOLDER,
        confirm_token: token,
      });
      assert.match(out, /^UPLOADED — 1 file/);
      assert.match(
        out,
        /WARNING: 1 audit-log entr\(ies\) could not be written/,
      );
    } finally {
      rmSync(log, { recursive: true, force: true });
    }
  });

  it('writes one audit line per file to the shared write log', async () => {
    rmSync(join(logDir, 'writes.jsonl'), { force: true });
    const token = tokenIn(await upload({ files: [zip, png], folder: FOLDER }));
    await upload({ files: [zip, png], folder: FOLDER, confirm_token: token });
    const lines = readFileSync(join(logDir, 'writes.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .filter((e) => e.type === 'drive_upload');
    assert.equal(lines.length, 2);
    assert.equal(lines[0].localPath, zip.replace(/^\/var\//, '/private/var/'));
    assert.equal(lines[0].parentId, FOLDER);
  });
});
