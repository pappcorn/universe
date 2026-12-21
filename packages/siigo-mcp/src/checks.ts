// Pure checks and keys: no network, no files. What a preview verifies locally
// before anything reaches Siigo, and the keys that tie a document to its
// duplicates.

import { createHash } from 'node:crypto';

import type { Tax } from './catalog';
import type { DocumentKind } from './documents';

export function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** Siigo's Idempotency-Key: letters and digits only, at most 30 characters
 *  (with a hyphen it answers `400 invalid_idempotency_key` and creates
 *  nothing). Derived from the document's fingerprint, so the same document
 *  always carries the same key and Siigo hands back the one it already made. */
export function idempotencyKey(fp: string): string {
  return `mcp${fp.slice(0, 27)}`;
}

export const REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,59}$/;

/** The marker a reference leaves in the document's observations, so the
 *  document can be found again in Siigo by what it was created from. */
export function referenceMarker(reference: string): string {
  return `[ref ${reference}]`;
}

export function withReference(
  observations: string | undefined,
  reference: string | undefined,
): string | undefined {
  if (!reference) return observations;
  const marker = referenceMarker(reference);
  if (observations?.includes(marker)) return observations;
  return observations ? `${observations}\n${marker}` : marker;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function hasMoreDecimals(n: number, max: number): boolean {
  const f = 10 ** max;
  return Math.abs(Math.round(n * f) - n * f) > 1e-6;
}

// ── Journals ─────────────────────────────────────────────────────────────────

export function journalBalance(
  items: Array<{ account: { movement: 'Debit' | 'Credit' }; value: number }>,
): { debit: number; credit: number; balanced: boolean } {
  let debit = 0;
  let credit = 0;
  for (const it of items)
    if (it.account.movement === 'Debit') debit += it.value;
    else credit += it.value;
  debit = round2(debit);
  credit = round2(credit);
  return { debit, credit, balanced: debit === credit };
}

// ── Totals ───────────────────────────────────────────────────────────────────

/** Tax types whose effect on a line's total the estimate knows: Siigo adds
 *  these to the line... */
const ADDED = new Set(['IVA', 'Impoconsumo']);
/** ...and subtracts these (verified: a 10,000 line with IVA 19% and
 *  Retefuente 2.5% totals 11,650). */
const WITHHELD = new Set(['Retefuente']);

export interface TotalEstimate {
  subtotal: number;
  added: number;
  withheld: number;
  total: number;
  /** Tax names the estimate could not account for. When not empty the total
   *  is only indicative. */
  unestimated: string[];
}

export function estimateTotal(
  items: Array<{
    quantity: number;
    price: number;
    discount?: number;
    taxes?: Array<{ id: number }>;
  }>,
  catalog: Tax[],
  discountType: 'Percentage' | 'Value' = 'Value',
): TotalEstimate {
  const byId = new Map(catalog.map((t) => [t.id, t]));
  let subtotal = 0;
  let added = 0;
  let withheld = 0;
  const unestimated = new Set<string>();
  for (const it of items) {
    const gross = it.quantity * it.price;
    const base =
      discountType === 'Percentage'
        ? gross * (1 - (it.discount ?? 0) / 100)
        : gross - (it.discount ?? 0);
    subtotal += base;
    for (const ref of it.taxes ?? []) {
      const t = byId.get(ref.id);
      const pct = Number(t?.percentage);
      if (!t || !Number.isFinite(pct)) {
        unestimated.add(t?.name ?? `tax ${ref.id}`);
      } else if (ADDED.has(t.type ?? '')) {
        added += round2((base * pct) / 100);
      } else if (WITHHELD.has(t.type ?? '')) {
        withheld += round2((base * pct) / 100);
      } else {
        unestimated.add(t.name ?? `tax ${ref.id}`);
      }
    }
  }
  subtotal = round2(subtotal);
  added = round2(added);
  withheld = round2(withheld);
  return {
    subtotal,
    added,
    withheld,
    total: round2(subtotal + added - withheld),
    unestimated: [...unestimated],
  };
}

export function sumValues(list: Array<{ value: number }> | undefined): number {
  return round2((list ?? []).reduce((s, x) => s + x.value, 0));
}

// ── Duplicate keys ───────────────────────────────────────────────────────────

const norm = (s: string) => s.trim().toUpperCase();
/** A document number as written, without leading zeros: 0042 and 42 match. */
const numKey = (n: unknown) =>
  String(n)
    .trim()
    .replace(/^0+(?=\d)/, '');

/** The keys that make two documents the same document, beyond identical
 *  content. A purchase is identified by its supplier and the supplier's own
 *  invoice number; a support document by its supplier and receipt number.
 *  Siigo enforces neither. */
export function naturalKeys(
  kind: DocumentKind,
  payload: Record<string, unknown>,
): string[] {
  const party = (p: unknown) => {
    const x = p as { identification: string; branch_office?: number };
    return `${norm(x.identification)}/${x.branch_office ?? 0}`;
  };
  if (kind === 'purchase') {
    const pi = payload.provider_invoice as { prefix: string; number: string };
    return [
      `purchase:${party(payload.supplier)}:${norm(pi.prefix)}-${numKey(pi.number)}`,
    ];
  }
  if (kind === 'support_document') {
    const r = payload.supplier_receipt_number as {
      prefix: string;
      number: string;
    };
    return [
      `support_document:${party(payload.supplier)}:${norm(r.prefix)}-${numKey(r.number)}`,
    ];
  }
  return [];
}

export function referenceKey(kind: DocumentKind, reference: string): string {
  return `${kind}:ref:${reference}`;
}

export function contentKey(kind: DocumentKind, fp: string): string {
  return `${kind}:content:${fp}`;
}

/** Does a document Siigo returned look like the one about to be created? */
export function matchesExisting(
  kind: DocumentKind,
  payload: Record<string, unknown>,
  reference: string | undefined,
  doc: Record<string, unknown>,
): boolean {
  if (
    reference &&
    typeof doc.observations === 'string' &&
    doc.observations.includes(referenceMarker(reference))
  )
    return true;
  const same = (a: unknown, b: unknown) => {
    const x = a as { identification?: string; branch_office?: number };
    const y = b as { identification?: string; branch_office?: number };
    return (
      !!x?.identification &&
      norm(String(x.identification)) ===
        norm(String(y?.identification ?? '')) &&
      (x.branch_office ?? 0) === (y?.branch_office ?? 0)
    );
  };
  const sameNumber = (a: unknown, b: unknown) => {
    const x = a as { prefix?: string; number?: string | number };
    const y = b as { prefix?: string; number?: string | number };
    return (
      !!x?.prefix &&
      !!y?.prefix &&
      norm(String(x.prefix)) === norm(String(y.prefix)) &&
      numKey(x.number) === numKey(y.number)
    );
  };
  if (kind === 'purchase')
    return (
      same(payload.supplier, doc.supplier) &&
      sameNumber(payload.provider_invoice, doc.provider_invoice)
    );
  if (kind === 'support_document')
    return (
      same(payload.supplier, doc.supplier) &&
      sameNumber(payload.supplier_receipt_number, doc.supplier_receipt_number)
    );
  return false;
}

/** Shift a YYYY-MM-DD date by whole days. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Today in Colombia (UTC-5), the date the DIAN goes by. */
export function todayInColombia(now: number = Date.now()): string {
  return new Date(now - 5 * 3600 * 1000).toISOString().slice(0, 10);
}
