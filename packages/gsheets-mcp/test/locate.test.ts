// sheet_locate must search shared drives, not only "My Drive".
//
// Drive's files.list defaults to the `user` corpus. supportsAllDrives and
// includeItemsFromAllDrives only ALLOW shared-drive items in the response;
// without corpora=allDrives, a spreadsheet stored in a shared drive is left out
// with 0 results and no error. These tests pin the query the connector sends.
//
//   npm test          (from packages/gsheets-mcp)

import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';

process.env.GSHEETS_CLIENT_ID = 'test-client';
process.env.GSHEETS_CLIENT_SECRET = 'test-secret';
process.env.GSHEETS_REFRESH_TOKEN = 'test-refresh';

import { locate } from '../src/core';

let listUrls: URL[] = [];

const realFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = realFetch;
});

globalThis.fetch = (async (url: string | URL) => {
  const u = String(url);
  const json = (o: unknown) => ({
    ok: true,
    status: 200,
    json: async () => o,
    text: async () => JSON.stringify(o),
  });
  if (u.includes('oauth2.googleapis.com/token')) {
    return json({ access_token: 'test-access', expires_in: 3600 });
  }
  if (u.startsWith('https://www.googleapis.com/drive/v3/files?')) {
    listUrls.push(new URL(u));
    return json({
      files: [
        {
          id: 'sheet-in-a-shared-drive',
          name: 'Budget 2027',
          mimeType: 'application/vnd.google-apps.spreadsheet',
        },
      ],
    });
  }
  throw new Error(`unexpected fetch in test: ${u}`);
}) as unknown as typeof fetch;

describe('sheet_locate — Drive search scope', () => {
  beforeEach(() => {
    listUrls = [];
  });

  it('searches every drive the account can reach (corpora=allDrives)', async () => {
    await locate('Budget');
    assert.equal(listUrls.length, 1);
    const p = listUrls[0].searchParams;
    assert.equal(p.get('corpora'), 'allDrives');
    assert.equal(p.get('supportsAllDrives'), 'true');
    assert.equal(p.get('includeItemsFromAllDrives'), 'true');
  });

  it('keeps the same scope when .xlsx files are included', async () => {
    await locate('Budget', { includeXlsx: true });
    assert.equal(listUrls[0].searchParams.get('corpora'), 'allDrives');
  });

  it('returns what Drive found', async () => {
    const files = await locate('Budget');
    assert.equal(files.length, 1);
    assert.equal(files[0].id, 'sheet-in-a-shared-drive');
  });
});
