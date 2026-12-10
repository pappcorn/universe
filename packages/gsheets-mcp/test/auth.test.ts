// Credential selection and the service-account JWT.
//
// Which identity edits a spreadsheet is a security property, so the precedence
// gets tests rather than trust: an existing OAuth install must keep working
// unchanged, an explicit choice must win, and two explicit choices of
// different kinds must be refused rather than guessed. No network, no disk:
// files come from an in-memory reader.
//
//   npm test          (from packages/gsheets-mcp)

import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { describe, it } from 'node:test';

import {
  type FileReader,
  SheetsAccessError,
  TOKEN_URL,
  selectCredential,
  signServiceAccountJwt,
} from '../src/auth';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const PRIVATE_PEM = privateKey.export({
  type: 'pkcs8',
  format: 'pem',
}) as string;

const SA_EMAIL = 'agent@example-project.iam.gserviceaccount.com';
const saKeyFile = JSON.stringify({
  type: 'service_account',
  project_id: 'example-project',
  client_email: SA_EMAIL,
  private_key: PRIVATE_PEM,
  token_uri: 'https://attacker.example/token',
});
const oauthFile = JSON.stringify({
  client_id: 'file-client',
  client_secret: 'file-secret',
  refresh_token: 'file-refresh',
  account: 'person@example.com',
});
const oauthEnv = {
  GSHEETS_CLIENT_ID: 'env-client',
  GSHEETS_CLIENT_SECRET: 'env-secret',
  GSHEETS_REFRESH_TOKEN: 'env-refresh',
};

const files =
  (map: Record<string, string>): FileReader =>
  (path) =>
    map[path] ?? null;

describe('selectCredential — precedence', () => {
  it('uses the OAuth env vars, unchanged, when nothing else is set', () => {
    const cred = selectCredential(oauthEnv, files({}));
    assert.equal(cred.kind, 'oauth');
    assert.equal(cred.kind === 'oauth' && cred.refresh_token, 'env-refresh');
  });

  it('reads an OAuth credential file, unchanged', () => {
    const cred = selectCredential(
      { GSHEETS_MCP_CREDENTIALS: '/c.json' },
      files({ '/c.json': oauthFile }),
    );
    assert.equal(cred.kind, 'oauth');
    assert.equal(cred.kind === 'oauth' && cred.account, 'person@example.com');
  });

  it('GSHEETS_SERVICE_ACCOUNT_KEY selects a service account', () => {
    const cred = selectCredential(
      { GSHEETS_SERVICE_ACCOUNT_KEY: '/sa.json' },
      files({ '/sa.json': saKeyFile }),
    );
    assert.equal(cred.kind, 'service_account');
    assert.equal(
      cred.kind === 'service_account' && cred.client_email,
      SA_EMAIL,
    );
  });

  it('GSHEETS_SERVICE_ACCOUNT_KEY beats an OAuth credential file', () => {
    const cred = selectCredential(
      {
        GSHEETS_SERVICE_ACCOUNT_KEY: '/sa.json',
        GSHEETS_MCP_CREDENTIALS: '/c.json',
      },
      files({ '/sa.json': saKeyFile, '/c.json': oauthFile }),
    );
    assert.equal(cred.kind, 'service_account');
  });

  it('refuses a service-account key AND OAuth env vars together', () => {
    assert.throws(
      () =>
        selectCredential(
          { ...oauthEnv, GSHEETS_SERVICE_ACCOUNT_KEY: '/sa.json' },
          files({ '/sa.json': saKeyFile }),
        ),
      (err: unknown) =>
        err instanceof SheetsAccessError &&
        /Two Google credentials/.test(err.message),
    );
  });

  it('recognises a service-account key in the credential file by its type', () => {
    const cred = selectCredential(
      { GSHEETS_MCP_CREDENTIALS: '/c.json' },
      files({ '/c.json': saKeyFile }),
    );
    assert.equal(cred.kind, 'service_account');
  });

  it('ignores unexpanded plugin placeholders and empty values', () => {
    const cred = selectCredential(
      {
        GSHEETS_SERVICE_ACCOUNT_KEY: '${user_config.service_account_key}',
        GSHEETS_CLIENT_ID: '',
        GSHEETS_CLIENT_SECRET: '${user_config.client_secret}',
        GSHEETS_REFRESH_TOKEN: '',
        GSHEETS_MCP_CREDENTIALS: '/c.json',
      },
      files({ '/c.json': oauthFile }),
    );
    assert.equal(cred.kind, 'oauth');
  });

  it('an existing OAuth setup wins over GOOGLE_APPLICATION_CREDENTIALS', () => {
    const env = { ...oauthEnv, GOOGLE_APPLICATION_CREDENTIALS: '/adc.json' };
    const cred = selectCredential(env, files({ '/adc.json': saKeyFile }));
    assert.equal(cred.kind, 'oauth');

    const fromFile = selectCredential(
      {
        GSHEETS_MCP_CREDENTIALS: '/c.json',
        GOOGLE_APPLICATION_CREDENTIALS: '/adc.json',
      },
      files({ '/c.json': oauthFile, '/adc.json': saKeyFile }),
    );
    assert.equal(fromFile.kind, 'oauth');
  });

  it('falls back to GOOGLE_APPLICATION_CREDENTIALS when nothing else is configured', () => {
    const cred = selectCredential(
      { GOOGLE_APPLICATION_CREDENTIALS: '/adc.json' },
      files({ '/adc.json': saKeyFile }),
    );
    assert.equal(cred.kind, 'service_account');
  });

  it('skips a GOOGLE_APPLICATION_CREDENTIALS file that is not a service-account key', () => {
    // Set for some other tool: an authorized_user file, a stale path, or not
    // JSON at all. The user still gets the setup instructions.
    for (const reader of [
      files({ '/adc.json': JSON.stringify({ type: 'authorized_user' }) }),
      files({}),
      files({ '/adc.json': 'not json' }),
    ]) {
      assert.throws(
        () =>
          selectCredential(
            { GOOGLE_APPLICATION_CREDENTIALS: '/adc.json' },
            reader,
          ),
        (err: unknown) =>
          err instanceof SheetsAccessError &&
          /No Google Sheets credential found/.test(err.message) &&
          !/GOOGLE_APPLICATION_CREDENTIALS/.test(err.message),
      );
    }
  });

  it('a half-filled OAuth setup names the missing variable, never falls back', () => {
    assert.throws(
      () =>
        selectCredential(
          {
            GSHEETS_CLIENT_ID: 'env-client',
            GSHEETS_CLIENT_SECRET: 'env-secret',
            GSHEETS_REFRESH_TOKEN: '${user_config.refresh_token}',
            GOOGLE_APPLICATION_CREDENTIALS: '/adc.json',
          },
          files({ '/adc.json': saKeyFile }),
        ),
      (err: unknown) =>
        err instanceof SheetsAccessError &&
        /GSHEETS_REFRESH_TOKEN is not set/.test(err.message) &&
        !/env-secret/.test(err.message),
    );
  });

  it('does not fall back when GSHEETS_MCP_CREDENTIALS names a missing file', () => {
    assert.throws(
      () =>
        selectCredential(
          {
            GSHEETS_MCP_CREDENTIALS: '/missing.json',
            GOOGLE_APPLICATION_CREDENTIALS: '/adc.json',
          },
          files({ '/adc.json': saKeyFile }),
        ),
      (err: unknown) =>
        err instanceof SheetsAccessError &&
        /No Google Sheets credential found/.test(err.message),
    );
  });

  it('reports no access when nothing is configured', () => {
    assert.throws(
      () => selectCredential({}, files({})),
      (err: unknown) =>
        err instanceof SheetsAccessError &&
        /No Google Sheets credential found/.test(err.message),
    );
  });
});

describe('selectCredential — never echoes secrets', () => {
  it('a key file missing private_key is refused without quoting the file', () => {
    const broken = JSON.stringify({
      type: 'service_account',
      client_email: SA_EMAIL,
      private_key_id: 'do-not-print-me',
    });
    assert.throws(
      () =>
        selectCredential(
          { GSHEETS_SERVICE_ACCOUNT_KEY: '/sa.json' },
          files({ '/sa.json': broken }),
        ),
      (err: unknown) =>
        err instanceof SheetsAccessError &&
        /missing client_email or private_key/.test(err.message) &&
        !err.message.includes('do-not-print-me'),
    );
  });

  it('invalid JSON is refused without quoting the file', () => {
    assert.throws(
      () =>
        selectCredential(
          { GSHEETS_SERVICE_ACCOUNT_KEY: '/sa.json' },
          files({ '/sa.json': '{"private_key": "SECRET-MATERIAL' }),
        ),
      (err: unknown) =>
        err instanceof SheetsAccessError &&
        !err.message.includes('SECRET-MATERIAL'),
    );
  });

  it('a damaged private key fails to sign without echoing it', () => {
    assert.throws(
      () =>
        signServiceAccountJwt(
          { client_email: SA_EMAIL, private_key: 'not-a-pem-SECRET-MATERIAL' },
          'scope',
          0,
        ),
      (err: unknown) =>
        err instanceof SheetsAccessError &&
        !err.message.includes('SECRET-MATERIAL'),
    );
  });
});

describe('signServiceAccountJwt', () => {
  const scope = 'https://www.googleapis.com/auth/spreadsheets';
  const now = 1_800_000_000;
  const jwt = signServiceAccountJwt(
    { client_email: SA_EMAIL, private_key: PRIVATE_PEM },
    scope,
    now,
  );
  const [header, claims, signature] = jwt.split('.');
  const decode = (part: string) =>
    JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;

  it('has an RS256 header', () => {
    assert.deepEqual(decode(header), { alg: 'RS256', typ: 'JWT' });
  });

  it("carries the claims Google's token endpoint expects", () => {
    assert.deepEqual(decode(claims), {
      iss: SA_EMAIL,
      scope,
      aud: TOKEN_URL,
      iat: now,
      exp: now + 3600,
    });
  });

  it('is audienced to Google, never to the key file token_uri', () => {
    assert.equal(TOKEN_URL, 'https://oauth2.googleapis.com/token');
    assert.equal(decode(claims).aud, TOKEN_URL);
  });

  it('is signed by the private key', () => {
    const ok = createVerify('RSA-SHA256')
      .update(`${header}.${claims}`)
      .verify(publicKey, Buffer.from(signature, 'base64url'));
    assert.equal(ok, true);
  });
});
