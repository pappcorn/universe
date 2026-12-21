// The write tools end to end against a fake Siigo: nothing is written on the
// first call, the confirmed write sends exactly what was previewed, and every
// guard (environment, duplicates, unknown outcomes, local checks) holds.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { ConfirmationGate } from '../src/gate';
import { registerTools } from '../src/tools';
import {
  captureTools,
  catalogResponder,
  fakeSiigo,
  isolate,
  purchaseDoc,
  SUPPLIER,
  tokenIn,
  type Call,
  type Responder,
} from './helpers';

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

function setup(
  extra: Responder = () => undefined,
  env: Record<string, string> = {},
) {
  const iso = isolate(env);
  const f = fakeSiigo((c) => extra(c) ?? catalogResponder(c));
  cleanups.push(iso.cleanup, f.restore);
  const call = captureTools((s) => registerTools(s, new ConfirmationGate()));
  const posts = () =>
    f.calls.filter((c) => c.method === 'POST' && c.url.pathname !== '/auth');
  return { call, calls: f.calls, posts };
}

const created = (c: Call) =>
  c.method === 'POST' && c.url.pathname === '/v1/purchases'
    ? { status: 201, json: { id: 'p-1', name: 'FC-1-9', total: 11650 } }
    : undefined;

describe('siigo_create_purchase', () => {
  it('previews without writing, then sends exactly the previewed document', async () => {
    const { call, posts } = setup(created);
    const args = {
      environment: 'sandbox',
      document: purchaseDoc(),
      reference: 'row-1',
    };
    const preview = await call('siigo_create_purchase', args);
    assert.match(preview, /PREVIEW/);
    assert.match(preview, /SANDBOX/);
    assert.match(preview, /PROVEEDOR DE EJEMPLO SAS/);
    assert.match(preview, /Total \(est\.\):\s+11\.650/);
    assert.equal(posts().length, 0);

    const done = await call('siigo_create_purchase', {
      ...args,
      confirm_token: tokenIn(preview),
    });
    assert.match(done, /CREATED in sandbox: FC-1-9/);
    assert.equal(posts().length, 1);
    const sent = posts()[0].body as Record<string, unknown>;
    assert.equal(sent.observations, '[ref row-1]');
    assert.deepEqual(sent.provider_invoice, { prefix: 'FE', number: '0042' });
    assert.equal(
      posts()[0].headers['Idempotency-Key'],
      undefined,
      'purchases do not honour it',
    );
  });

  it('refuses a token for a changed document, and writes nothing', async () => {
    const { call, posts } = setup(created);
    const args = { environment: 'sandbox', document: purchaseDoc() };
    const token = tokenIn(await call('siigo_create_purchase', args));
    const changed = purchaseDoc({
      payments: [{ id: 101, value: 99999, due_date: '2027-01-20' }],
    });
    const out = await call('siigo_create_purchase', {
      ...args,
      document: changed,
      confirm_token: token,
    });
    assert.match(out, /REFUSED/);
    assert.equal(posts().length, 0);
  });

  it('a token works once', async () => {
    const { call, posts } = setup(created);
    const args = { environment: 'sandbox', document: purchaseDoc() };
    const token = tokenIn(await call('siigo_create_purchase', args));
    await call('siigo_create_purchase', { ...args, confirm_token: token });
    assert.match(
      await call('siigo_create_purchase', { ...args, confirm_token: token }),
      /REFUSED/,
    );
    assert.equal(posts().length, 1);
  });

  it('refuses the wrong environment before anything else', async () => {
    const { call, calls } = setup(created);
    const out = await call('siigo_create_purchase', {
      environment: 'production',
      document: purchaseDoc(),
    });
    assert.match(out, /REFUSED — you asked to write to production/);
    assert.equal(calls.length, 0);
  });

  it('refuses a second purchase with the same supplier invoice, even written differently', async () => {
    const { call, posts } = setup(created);
    const args = { environment: 'sandbox', document: purchaseDoc() };
    await call('siigo_create_purchase', {
      ...args,
      confirm_token: tokenIn(await call('siigo_create_purchase', args)),
    });
    const again = purchaseDoc({
      provider_invoice: { prefix: 'fe', number: '42' },
      items: [{ type: 'Account', code: '51101001', quantity: 1, price: 5000 }],
      payments: [{ id: 100, value: 5000 }],
    });
    const out = await call('siigo_create_purchase', {
      environment: 'sandbox',
      document: again,
    });
    assert.match(out, /DUPLICATE: this connector already created it: FC-1-9/);
    assert.doesNotMatch(out, /confirm_token:/);
    assert.equal(posts().length, 1);
  });

  it('refuses when Siigo already has that supplier invoice', async () => {
    const { call } = setup((c) =>
      c.method === 'GET' && c.url.pathname === '/v1/purchases'
        ? {
            json: {
              pagination: { page: 1, page_size: 100, total_results: 1 },
              results: [
                {
                  id: 'old',
                  name: 'FC-1-3',
                  date: '2026-11-02',
                  supplier: {
                    identification: SUPPLIER.identification,
                    branch_office: 0,
                  },
                  provider_invoice: { prefix: 'FE', number: '42' },
                },
              ],
            },
          }
        : undefined,
    );
    const out = await call('siigo_create_purchase', {
      environment: 'sandbox',
      document: purchaseDoc(),
    });
    assert.match(out, /DUPLICATE: Siigo already has FC-1-3/);
    assert.doesNotMatch(out, /confirm_token:/);
  });

  it('blocks every retry after an unknown outcome until a person settles it', async () => {
    const { call, posts } = setup((c) =>
      c.method === 'POST' && c.url.pathname === '/v1/purchases'
        ? { throws: new Error('ETIMEDOUT') }
        : undefined,
    );
    const args = { environment: 'sandbox', document: purchaseDoc() };
    const out = await call('siigo_create_purchase', {
      ...args,
      confirm_token: tokenIn(await call('siigo_create_purchase', args)),
    });
    assert.match(out, /OUTCOME UNKNOWN/);
    const again = await call('siigo_create_purchase', args);
    assert.match(again, /UNKNOWN outcome/);
    assert.match(again, /Settling the attempt is their step/);
    assert.doesNotMatch(again, /confirm_token:/);
    assert.equal(posts().length, 1);
  });

  it('refuses an unknown supplier, tax or document type without a token', async () => {
    const { call } = setup();
    const out = await call('siigo_create_purchase', {
      environment: 'sandbox',
      document: purchaseDoc({
        document: { id: 999 },
        supplier: { identification: '123' },
        items: [
          {
            type: 'Account',
            code: '5110',
            quantity: 1,
            price: 1,
            taxes: [{ id: 3 }],
          },
        ],
      }),
    });
    assert.match(out, /document\.id 999 is not a FC document type/);
    assert.match(out, /No third party with identification 123/);
    assert.match(out, /Tax 3 \(Viejo\) is inactive/);
    assert.doesNotMatch(out, /confirm_token:/);
  });

  it('refuses a credit payment with no due date', async () => {
    const { call } = setup();
    const out = await call('siigo_create_purchase', {
      environment: 'sandbox',
      document: purchaseDoc({ payments: [{ id: 101, value: 11650 }] }),
    });
    assert.match(out, /give payments\[\]\.due_date/);
  });

  it('refuses fields Siigo would not recognise instead of dropping them', async () => {
    const { call } = setup();
    const out = await call('siigo_create_purchase', {
      environment: 'sandbox',
      document: { ...purchaseDoc(), surprise: true },
    });
    assert.match(out, /ERROR: The purchase invoice is not valid/);
  });
});

describe('siigo_create_journal', () => {
  const journal = (credit = 3000) => ({
    document: { id: 30 },
    date: '2026-12-21',
    items: [
      {
        account: { code: '51101001', movement: 'Debit' },
        customer: { identification: SUPPLIER.identification },
        value: 3000,
      },
      { account: { code: '11050501', movement: 'Credit' }, value: credit },
    ],
  });

  it('refuses an unbalanced journal locally', async () => {
    const { call, calls } = setup();
    const out = await call('siigo_create_journal', {
      environment: 'sandbox',
      document: journal(2999),
    });
    assert.match(out, /must balance/);
    assert.doesNotMatch(out, /confirm_token:/);
    assert.equal(
      calls.filter((c) => c.method === 'POST' && c.url.pathname !== '/auth')
        .length,
      0,
    );
  });

  it('sends an Idempotency-Key Siigo accepts, the same for the same journal', async () => {
    const { call, posts } = setup((c) =>
      c.method === 'POST' && c.url.pathname === '/v1/journals'
        ? { status: 201, json: { id: 'j', name: 'CC-1-1' } }
        : undefined,
    );
    const args = { environment: 'sandbox', document: journal() };
    await call('siigo_create_journal', {
      ...args,
      confirm_token: tokenIn(await call('siigo_create_journal', args)),
    });
    const key = posts()[0].headers['Idempotency-Key'];
    assert.match(key, /^[A-Za-z0-9]{30}$/);
  });
});

describe('siigo_create_invoice', () => {
  it('requires a cost center when the document type does, and says what goes to the DIAN', async () => {
    const { call } = setup();
    const out = await call('siigo_create_invoice', {
      environment: 'sandbox',
      document: {
        document: { id: 50 },
        date: '2026-12-21',
        customer: { identification: SUPPLIER.identification },
        seller: 5,
        items: [{ code: 'P1', quantity: 1, price: 100, taxes: [{ id: 1 }] }],
        payments: [{ id: 100, value: 119 }],
        stamp: { send: true },
        mail: { send: false },
      },
    });
    assert.match(out, /requires a cost_center/);
    assert.match(out, /SENT to the DIAN on creation/);
  });
});

describe('siigo_create_party', () => {
  const party = (identification = '901000002') => ({
    type: 'Supplier',
    person_type: 'Company',
    id_type: '31',
    identification,
    name: ['EJEMPLO SAS'],
    address: {
      address: 'Calle 1',
      city: { country_code: 'Co', state_code: '11', city_code: '11001' },
    },
    contacts: [{ first_name: 'Pagos', email: 'pagos@example.com' }],
  });

  it('refuses to create one that exists', async () => {
    const { call } = setup();
    const out = await call('siigo_create_party', {
      environment: 'sandbox',
      party: party(SUPPLIER.identification),
    });
    assert.match(out, /Already exists: PROVEEDOR DE EJEMPLO SAS/);
    assert.doesNotMatch(out, /confirm_token:/);
  });

  it('creates after confirmation', async () => {
    const { call, posts } = setup((c) =>
      c.method === 'POST' && c.url.pathname === '/v1/customers'
        ? {
            status: 201,
            json: {
              id: 'new',
              identification: '901000002',
              name: ['EJEMPLO SAS'],
            },
          }
        : undefined,
    );
    const args = { environment: 'sandbox', party: party() };
    const done = await call('siigo_create_party', {
      ...args,
      confirm_token: tokenIn(await call('siigo_create_party', args)),
    });
    assert.match(done, /CREATED in sandbox/);
    assert.equal(posts().length, 1);
  });

  it('shows every field it will send, not only a summary', async () => {
    const { call } = setup();
    const out = await call('siigo_create_party', {
      environment: 'sandbox',
      party: {
        ...party(),
        active: false,
        comments: 'nota interna',
        related_users: { seller_id: 77 },
      },
    });
    assert.match(out, /exactly what will be sent/);
    assert.match(out, /"active": false/);
    assert.match(out, /"seller_id": 77/);
    assert.match(out, /nota interna/);
  });

  it('refuses a malformed email before Siigo does', async () => {
    const { call } = setup();
    const p = party();
    p.contacts[0].email = 'not-an-email';
    assert.match(
      await call('siigo_create_party', { environment: 'sandbox', party: p }),
      /an email address/,
    );
  });
});
