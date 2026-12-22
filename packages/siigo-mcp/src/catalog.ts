// The account's catalogs: the ids every document points at. In Siigo every id
// (document type, tax, payment type, seller, cost center) belongs to ONE
// company. The sandbox's ids are not production's, and one company's are not
// another's. They are always read from the account, never assumed.
//
// Reads are cached for a few minutes per process: a preview checks several of
// them, and the sandbox allows only 10 requests a minute.
//
// There is no endpoint for the chart of accounts (PUC). An account code in a
// journal or an `Account` item is checked by Siigo when the document is
// created (`invalid_account`), not before.

import { getPage, request } from './api';

const TTL_MS = 10 * 60 * 1000;
const cache = new Map<string, { at: number; value: Promise<unknown> }>();

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value as Promise<T>;
  const value = load();
  cache.set(key, { at: Date.now(), value });
  value.catch(() => cache.delete(key));
  return value;
}

export function clearCatalogCache(): void {
  cache.clear();
}

/** Document-type codes Siigo's `GET /v1/document-types?type=` answers to. */
export const DOCUMENT_TYPE_CODES = [
  'FV', // factura de venta
  'NC', // nota crédito
  'FC', // factura de compra
  'DS', // documento soporte
  'CC', // comprobante contable
  'RC', // recibo de caja
  'RP', // recibo de pago / egreso
] as const;
export type DocumentTypeCode = (typeof DOCUMENT_TYPE_CODES)[number];

export interface DocumentType {
  id: number;
  code?: string;
  name?: string;
  description?: string;
  type?: string;
  active?: boolean;
  cost_center?: boolean;
  cost_center_mandatory?: boolean;
  electronic_type?: string;
  seller_by_item?: boolean;
  automatic_number?: boolean;
}

export function documentTypes(type: DocumentTypeCode): Promise<DocumentType[]> {
  return cached(`dt:${type}`, () =>
    request<DocumentType[]>('GET', '/v1/document-types', { query: { type } }),
  );
}

export interface Tax {
  id: number;
  name?: string;
  type?: string;
  percentage?: number;
  active?: boolean;
}

export function taxes(): Promise<Tax[]> {
  return cached('taxes', () => request<Tax[]>('GET', '/v1/taxes'));
}

export interface PaymentType {
  id: number;
  name?: string;
  type?: string;
  active?: boolean;
  due_date?: boolean;
}

/** Siigo lists payment types per document: FV (sales), NC, RC, and FC, whose
 *  list also serves support documents and payment receipts. */
export const PAYMENT_TYPE_DOCUMENTS = ['FV', 'NC', 'RC', 'FC'] as const;
export type PaymentTypeDocument = (typeof PAYMENT_TYPE_DOCUMENTS)[number];

export function paymentTypes(
  documentType: PaymentTypeDocument,
): Promise<PaymentType[]> {
  return cached(`pt:${documentType}`, () =>
    request<PaymentType[]>('GET', '/v1/payment-types', {
      query: { document_type: documentType },
    }),
  );
}

export interface CostCenter {
  id: number;
  code?: string;
  name?: string;
  active?: boolean;
}

export function costCenters(): Promise<CostCenter[]> {
  return cached('cc', () => request<CostCenter[]>('GET', '/v1/cost-centers'));
}

export interface AccountGroup {
  id: number;
  name?: string;
  active?: boolean;
}

export function accountGroups(): Promise<AccountGroup[]> {
  return cached('ag', () =>
    request<AccountGroup[]>('GET', '/v1/account-groups'),
  );
}

export interface User {
  id: number;
  username?: string;
  first_name?: string;
  last_name?: string;
  email?: string;
  active?: boolean;
}

/** Sellers (`seller` on a sales invoice) are Siigo users. */
export function users(): Promise<User[]> {
  return cached('users', async () => {
    const out: User[] = [];
    for (let page = 1; page <= 10; page++) {
      const p = await getPage<User>('/v1/users', { page, page_size: 100 });
      out.push(...p.results);
      if (!p.results.length || p.total === undefined || out.length >= p.total)
        break;
    }
    return out;
  });
}

export interface Product {
  id?: string;
  code: string;
  name?: string;
  type?: string;
  active?: boolean;
  taxes?: Tax[];
  account_group?: { id?: number; name?: string };
}

/** One product by its code. Listing every product is not offered: an
 *  account can hold thousands, and each page is a request. */
export async function productByCode(code: string): Promise<Product | null> {
  const p = await getPage<Product>('/v1/products', { code });
  return p.results.find((x) => x.code === code) ?? null;
}

export async function productsPage(
  page: number,
): Promise<{ results: Product[]; total: number | undefined }> {
  const p = await getPage<Product>('/v1/products', { page, page_size: 100 });
  return { results: p.results, total: p.total };
}
