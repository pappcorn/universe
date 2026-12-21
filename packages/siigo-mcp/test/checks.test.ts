import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  estimateTotal,
  hasMoreDecimals,
  idempotencyKey,
  journalBalance,
  matchesExisting,
  naturalKeys,
  withReference,
} from '../src/checks';

describe('checks', () => {
  it('estimates a purchase line the way Siigo totals it', () => {
    // Verified in Siigo's sandbox: 10,000 + IVA 19% − Retefuente 2.5% = 11,650.
    const est = estimateTotal(
      [{ quantity: 1, price: 10000, taxes: [{ id: 1 }, { id: 2 }] }],
      [
        { id: 1, name: 'IVA 19%', type: 'IVA', percentage: 19 },
        { id: 2, name: 'Compras 2.5%', type: 'Retefuente', percentage: 2.5 },
      ],
    );
    assert.equal(est.total, 11650);
    assert.deepEqual(est.unestimated, []);
  });

  it('says which taxes it could not estimate', () => {
    const est = estimateTotal(
      [{ quantity: 1, price: 100, taxes: [{ id: 9 }] }],
      [{ id: 9, name: 'ReteICA', type: 'ReteICA', percentage: 11.04 }],
    );
    assert.deepEqual(est.unestimated, ['ReteICA']);
  });

  it('balances a journal to the cent', () => {
    const b = journalBalance([
      { account: { movement: 'Debit' }, value: 0.1 },
      { account: { movement: 'Debit' }, value: 0.2 },
      { account: { movement: 'Credit' }, value: 0.3 },
    ]);
    assert.equal(b.balanced, true);
    assert.equal(
      journalBalance([
        { account: { movement: 'Debit' }, value: 100 },
        { account: { movement: 'Credit' }, value: 99.99 },
      ]).balanced,
      false,
    );
  });

  it('makes idempotency keys Siigo accepts: alphanumeric, 30 characters', () => {
    const k = idempotencyKey('a'.repeat(64));
    assert.match(k, /^[A-Za-z0-9]{30}$/);
  });

  it('treats 0042 and 42 as the same supplier invoice', () => {
    const a = naturalKeys('purchase', {
      supplier: { identification: '900' },
      provider_invoice: { prefix: 'fe', number: '0042' },
    });
    const b = naturalKeys('purchase', {
      supplier: { identification: '900', branch_office: 0 },
      provider_invoice: { prefix: 'FE', number: '42' },
    });
    assert.deepEqual(a, b);
    assert.equal(
      matchesExisting(
        'purchase',
        {
          supplier: { identification: '900' },
          provider_invoice: { prefix: 'FE', number: '42' },
        },
        undefined,
        {
          supplier: { identification: '900', branch_office: 0 },
          provider_invoice: { prefix: 'FE', number: '0042' },
        },
      ),
      true,
    );
  });

  it('finds a document by its reference marker', () => {
    assert.equal(withReference('Pago', 'row-7'), 'Pago\n[ref row-7]');
    assert.equal(withReference(undefined, 'row-7'), '[ref row-7]');
    assert.equal(
      matchesExisting('journal', {}, 'row-7', {
        observations: 'algo\n[ref row-7]',
      }),
      true,
    );
    assert.equal(
      matchesExisting('journal', {}, 'row-7', { observations: '[ref row-70]' }),
      false,
    );
  });

  it('counts decimals', () => {
    assert.equal(hasMoreDecimals(1.23, 2), false);
    assert.equal(hasMoreDecimals(1.234, 2), true);
  });
});

describe('discounts', () => {
  it('reads a percentage discount as a percentage', () => {
    const tax = [{ id: 1, name: 'IVA 19%', type: 'IVA', percentage: 19 }];
    assert.equal(
      estimateTotal(
        [{ quantity: 1, price: 1000, discount: 10, taxes: [{ id: 1 }] }],
        tax,
        'Percentage',
      ).total,
      1071,
    );
    assert.equal(
      estimateTotal(
        [{ quantity: 1, price: 1000, discount: 10, taxes: [{ id: 1 }] }],
        tax,
        'Value',
      ).total,
      1178.1,
    );
  });
});
