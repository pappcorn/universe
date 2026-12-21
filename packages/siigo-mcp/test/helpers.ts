// Shared test scaffolding: a fake Siigo behind `fetch`, a fake clock, and a
// way to call registered MCP tool handlers directly. Nothing here talks to the
// network or reads the real machine's credential files.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resetApiState } from '../src/api';
import { clearCatalogCache } from '../src/catalog';
import { resetConfigCache } from '../src/config';

export interface Call {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body?: unknown;
}

export const ACCESS_KEY = 'test-access-key-must-never-appear';

/** Throwaway state dir, a credential through the environment, a fake clock
 *  whose sleeps advance it. Returns a cleanup. */
export function isolate(extraEnv: Record<string, string> = {}): {
  dir: string;
  cleanup: () => void;
} {
  const dir = mkdtempSync(join(tmpdir(), 'siigo-mcp-test-'));
  for (const k of Object.keys(process.env))
    if (k.startsWith('SIIGO_')) delete process.env[k];
  Object.assign(process.env, {
    SIIGO_MCP_CREDENTIALS: join(dir, 'missing.json'),
    SIIGO_MCP_STATE_DIR: join(dir, 'state'),
    SIIGO_USERNAME: 'sandbox@siigoapi.com',
    SIIGO_ACCESS_KEY: ACCESS_KEY,
    SIIGO_ENVIRONMENT: 'sandbox',
    ...extraEnv,
  });
  let t = 1_700_000_000_000;
  resetConfigCache();
  clearCatalogCache();
  resetApiState({
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
  });
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export type Responder = (call: Call) =>
  | {
      status?: number;
      json?: unknown;
      headers?: Record<string, string>;
      throws?: Error;
    }
  | undefined;

/** Install a fake fetch. `respond` returns undefined for an unexpected call,
 *  which fails the test loudly. /auth is answered unless `respond` handles it. */
export function fakeSiigo(respond: Responder): {
  calls: Call[];
  restore: () => void;
} {
  const calls: Call[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (
    input: string | URL,
    init: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
    } = {},
  ) => {
    const call: Call = {
      method: init.method ?? 'GET',
      url: new URL(String(input)),
      headers: init.headers ?? {},
      body: init.body ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    let r = respond(call);
    if (!r && call.url.pathname === '/auth')
      r = {
        json: {
          access_token: 'tok-123',
          expires_in: 86400,
          token_type: 'Bearer',
        },
      };
    if (!r)
      throw new Error(`unexpected fetch in test: ${call.method} ${call.url}`);
    if (r.throws) throw r.throws;
    const status = r.status ?? 200;
    const text = r.json === undefined ? '' : JSON.stringify(r.json);
    const headers = new Map(
      Object.entries(r.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
    );
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (k: string) => headers.get(k.toLowerCase()) ?? null },
      text: async () => text,
    };
  }) as unknown as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = real) };
}

type Handler = (
  args: Record<string, unknown>,
) => Promise<{ content: Array<{ text: string }> }>;

export function captureTools(
  register: (server: never) => void,
): (tool: string, args?: Record<string, unknown>) => Promise<string> {
  const handlers: Record<string, Handler> = {};
  register({
    registerTool: (name: string, _cfg: unknown, fn: Handler) => {
      handlers[name] = fn;
    },
  } as never);
  return async (tool, args = {}) => {
    const h = handlers[tool];
    if (!h) throw new Error(`no tool ${tool}`);
    return (await h(args)).content[0].text;
  };
}

export function tokenIn(preview: string): string {
  const m = /confirm_token: ([a-f0-9]+)/.exec(preview);
  if (!m) throw new Error(`no confirm_token in:\n${preview}`);
  return m[1];
}

// ── A small fake account ─────────────────────────────────────────────────────

export const SUPPLIER = {
  id: '11111111-1111-4111-8111-111111111111',
  type: 'Supplier',
  person_type: 'Company',
  identification: '900000001',
  branch_office: 0,
  name: ['PROVEEDOR DE EJEMPLO SAS'],
  active: true,
};

/** Catalog and lookup answers shared by the tool tests. */
export function catalogResponder(call: Call): ReturnType<Responder> {
  const p = call.url.pathname;
  const q = call.url.searchParams;
  if (call.method !== 'GET') return undefined;
  if (p === '/v1/document-types') {
    const t = q.get('type');
    const list: Record<string, unknown[]> = {
      FC: [{ id: 10, code: '1', name: 'Compra', type: 'FC', active: true }],
      DS: [
        {
          id: 20,
          code: '1',
          name: 'Documento soporte',
          type: 'DS',
          active: true,
          electronic_type: 'Electronic',
        },
      ],
      CC: [{ id: 30, code: '1', name: 'Ajustes', type: 'CC', active: true }],
      RP: [{ id: 40, code: '1', name: 'Egreso', type: 'RP', active: true }],
      FV: [
        {
          id: 50,
          code: '1',
          name: 'Factura',
          type: 'FV',
          active: true,
          electronic_type: 'ElectronicInvoice',
          cost_center_mandatory: true,
        },
      ],
    };
    return { json: list[t ?? ''] ?? [] };
  }
  if (p === '/v1/taxes')
    return {
      json: [
        { id: 1, name: 'IVA 19%', type: 'IVA', percentage: 19, active: true },
        {
          id: 2,
          name: 'Retefuente 2.5%',
          type: 'Retefuente',
          percentage: 2.5,
          active: true,
        },
        { id: 3, name: 'Viejo', type: 'IVA', percentage: 16, active: false },
      ],
    };
  if (p === '/v1/payment-types')
    return {
      json: [
        {
          id: 100,
          name: 'Efectivo',
          type: 'CarteraProveedor',
          active: true,
          due_date: false,
        },
        {
          id: 101,
          name: 'Crédito',
          type: 'Proveedor',
          active: true,
          due_date: true,
        },
      ],
    };
  if (p === '/v1/cost-centers')
    return { json: [{ id: 7, code: 'A', name: 'Admin', active: true }] };
  if (p === '/v1/users')
    return {
      json: {
        pagination: { page: 1, page_size: 100, total_results: 1 },
        results: [{ id: 5, first_name: 'Ana', active: true }],
      },
    };
  if (p === '/v1/customers') {
    const found = q.get('identification') === SUPPLIER.identification;
    return {
      json: {
        pagination: { page: 1, page_size: 25, total_results: found ? 1 : 0 },
        results: found ? [SUPPLIER] : [],
      },
    };
  }
  if (
    /^\/v1\/(purchases|purchase-support-documents|journals|payment-receipts|invoices)$/.test(
      p,
    )
  )
    return {
      json: {
        pagination: { page: 1, page_size: 100, total_results: 0 },
        results: [],
      },
    };
  return undefined;
}

export function purchaseDoc(over: Record<string, unknown> = {}) {
  return {
    document: { id: 10 },
    date: '2026-12-21',
    supplier: { identification: SUPPLIER.identification },
    provider_invoice: { prefix: 'FE', number: '0042' },
    items: [
      {
        type: 'Account',
        code: '51101001',
        description: 'Servicio',
        quantity: 1,
        price: 10000,
        taxes: [{ id: 1 }, { id: 2 }],
      },
    ],
    payments: [{ id: 101, value: 11650, due_date: '2027-01-20' }],
    ...over,
  };
}
