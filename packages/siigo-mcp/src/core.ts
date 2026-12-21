// Typed Siigo operations, shared by tools.ts (MCP) and cli.ts. Reads go
// straight to the API. Writes are split in two: prepare*() checks everything
// it can and describes the document without sending anything; execute*()
// sends exactly the payload prepare*() produced. The confirmation between the
// two lives in tools.ts (gate.ts) for the assistant, and in cli.ts for a
// person at a terminal.
//
// There is no delete, no edit and no annulment here: a document with legal
// weight is corrected by a person in Siigo Nube (CONTRIBUTING rule 5).

import { getPage, request, SiigoApiError } from './api';
import {
  costCenters,
  documentTypes,
  paymentTypes,
  taxes,
  users,
  type DocumentType,
} from './catalog';
import {
  addDays,
  contentKey,
  estimateTotal,
  fingerprint,
  hasMoreDecimals,
  idempotencyKey,
  journalBalance,
  matchesExisting,
  naturalKeys,
  REFERENCE_PATTERN,
  referenceKey,
  sumValues,
  todayInColombia,
  withReference,
} from './checks';
import { loadConfig, type Environment } from './config';
import {
  KINDS,
  SCHEMAS,
  partySchema,
  type AnyPayload,
  type DocumentKind,
  type InvoicePayload,
  type JournalPayload,
  type PartyPayload,
  type PaymentReceiptPayload,
  type PurchasePayload,
  type ReadableKind,
  type SupportDocumentPayload,
} from './documents';
import { Ledger, type Attempt } from './ledger';

// ── Helpers ──────────────────────────────────────────────────────────────────

export function ledger(
  who: {
    environment: Environment;
    username: string;
    stateDir: string;
  } = loadConfig(),
): Ledger {
  return new Ledger(who.stateDir, who.environment, who.username);
}

export function environmentBanner(env: Environment): string {
  return env === 'production'
    ? 'PRODUCTION: a real company, real books; electronic documents go to the DIAN'
    : "SANDBOX: Siigo's shared test company (other integrators see and change it; put nothing real there)";
}

const cop = (n: number) =>
  `${n.toLocaleString('es-CO', { maximumFractionDigits: 2 })}`;

function partyName(p: PartyRecord): string {
  return (
    p.commercial_name ||
    (Array.isArray(p.name) ? p.name.join(' ') : String(p.name ?? '')) ||
    '(no name)'
  );
}

// ── Account ──────────────────────────────────────────────────────────────────

/** Sign in, which proves the credential, and say where it writes. */
export async function whoami(): Promise<{
  environment: Environment;
  username: string;
  source: string;
  ratePerMinute: number;
  ledger: string;
}> {
  const cfg = loadConfig();
  // An uncached authenticated call, so it proves the credential every time.
  await request('GET', '/v1/document-types', { query: { type: 'RP' } });
  return {
    environment: cfg.environment,
    username: cfg.username,
    source: cfg.source,
    ratePerMinute: cfg.ratePerMinute,
    ledger: ledger().path,
  };
}

// ── Third parties ────────────────────────────────────────────────────────────

export interface PartyRecord {
  id: string;
  type?: string;
  person_type?: string;
  id_type?: { code?: string; name?: string };
  identification: string;
  check_digit?: string;
  branch_office?: number;
  name?: string[];
  commercial_name?: string;
  active?: boolean;
  vat_responsible?: boolean;
  contacts?: Array<{ first_name?: string; last_name?: string; email?: string }>;
  address?: {
    address?: string;
    city?: { city_name?: string; state_name?: string };
  };
}

/** Search by identification. Siigo's `identification` filter can return near
 *  matches, so only exact ones are kept. */
export async function findParty(
  identification: string,
  branchOffice?: number,
): Promise<PartyRecord[]> {
  const page = await getPage<PartyRecord>('/v1/customers', {
    identification: identification.trim(),
    branch_office: branchOffice,
  });
  return page.results.filter(
    (c) =>
      String(c.identification).trim().toUpperCase() ===
        identification.trim().toUpperCase() &&
      (branchOffice === undefined || (c.branch_office ?? 0) === branchOffice),
  );
}

export function describeParty(p: PartyRecord): string {
  const emails = (p.contacts ?? []).map((c) => c.email).filter(Boolean);
  return [
    `${partyName(p)}`,
    `  id: ${p.id}`,
    `  identification: ${p.id_type?.name ?? p.id_type?.code ?? ''} ${p.identification}${
      p.check_digit ? `-${p.check_digit}` : ''
    } · branch ${p.branch_office ?? 0}`,
    `  type: ${p.type ?? '?'} · ${p.person_type ?? '?'} · ${p.active === false ? 'INACTIVE' : 'active'}`,
    `  emails: ${emails.length ? emails.join(', ') : 'none'}`,
  ].join('\n');
}

// ── Reading documents ────────────────────────────────────────────────────────

export interface DocumentRecord extends Record<string, unknown> {
  id: string;
  name?: string;
  date?: string;
  total?: number;
  balance?: number;
  observations?: string;
  metadata?: { created?: string };
}

export interface ListFilters {
  created_start?: string;
  created_end?: string;
  date_start?: string;
  date_end?: string;
  page?: number;
  page_size?: number;
}

export async function listDocuments(
  kind: ReadableKind,
  filters: ListFilters = {},
): Promise<{
  results: DocumentRecord[];
  page: number;
  total: number | undefined;
  filtered: boolean;
}> {
  const info = KINDS[kind];
  const p = await getPage<DocumentRecord>(info.path, {
    ...filters,
    page: filters.page ?? 1,
    page_size: filters.page_size ?? 50,
  });
  const wanted =
    filters.created_start ||
    filters.created_end ||
    filters.date_start ||
    filters.date_end;
  return {
    results: p.results,
    page: p.page,
    total: p.total,
    filtered: Boolean(wanted) && info.filtersByCreated,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One document, by Siigo's id (a UUID) or by its name (FV-1-123). By name
 *  works where Siigo filters its list by name: invoices for sure. */
export async function getDocument(
  kind: ReadableKind,
  ref: string,
): Promise<DocumentRecord> {
  const info = KINDS[kind];
  const r = ref.trim();
  if (UUID.test(r)) return request<DocumentRecord>('GET', `${info.path}/${r}`);
  if (!/^[A-Za-z0-9-]+$/.test(r))
    throw new Error(`"${ref}" is neither a Siigo id nor a document name.`);
  const page = await getPage<DocumentRecord>(info.path, { name: r });
  const hit = page.results.find(
    (d) => String(d.name).toUpperCase() === r.toUpperCase(),
  );
  if (!hit)
    throw new Error(
      `No ${info.label} named ${r} in the first page Siigo returned. This list may not ` +
        'filter by name: find its id with siigo_list_documents and read it by id.',
    );
  return request<DocumentRecord>('GET', `${info.path}/${hit.id}`);
}

// ── Preparing a write ────────────────────────────────────────────────────────

export interface Plan {
  kind: DocumentKind;
  environment: Environment;
  username: string;
  payload: AnyPayload;
  reference?: string;
  fingerprint: string;
  idempotencyKey?: string;
  keys: string[];
  /** Human-readable description of the document. */
  summary: string[];
  /** Problems that stop the write: no token is issued while any remains. */
  blocking: string[];
  /** Things the person should know before saying yes. */
  warnings: string[];
  /** What the duplicate check covered. */
  duplicateCheck: string[];
}

function decimalsProblems(kind: DocumentKind, payload: AnyPayload): string[] {
  const out: string[] = [];
  const check = (n: number | undefined, where: string, max: number) => {
    if (n !== undefined && hasMoreDecimals(n, max))
      out.push(`${where} has more than ${max} decimals (${n}).`);
  };
  const p = payload as {
    items?: Array<{ price?: number; quantity?: number; value?: number }>;
    payments?: Array<{ value: number }>;
    payment?: { value: number };
  };
  (p.items ?? []).forEach((it, i) => {
    check(it.price, `items[${i}].price`, 6);
    check(it.quantity, `items[${i}].quantity`, 2);
    check(it.value, `items[${i}].value`, 2);
  });
  (p.payments ?? []).forEach((x, i) =>
    check(x.value, `payments[${i}].value`, 2),
  );
  check(p.payment?.value, 'payment.value', 2);
  void kind;
  return out;
}

async function checkDocumentType(
  kind: DocumentKind,
  id: number,
  plan: Plan,
): Promise<DocumentType | undefined> {
  const info = KINDS[kind];
  const list = await documentTypes(info.typeCode);
  const dt = list.find((d) => d.id === id);
  if (!dt) {
    plan.blocking.push(
      `document.id ${id} is not a ${info.typeCode} document type in this account. ` +
        `List them with siigo_catalog document_types type=${info.typeCode}.`,
    );
    return undefined;
  }
  if (dt.active === false)
    plan.blocking.push(`Document type ${id} (${dt.name}) is inactive.`);
  return dt;
}

async function checkParty(
  ref: { identification: string; branch_office?: number },
  role: string,
  plan: Plan,
): Promise<PartyRecord | undefined> {
  const found = await findParty(ref.identification, ref.branch_office ?? 0);
  if (!found.length) {
    plan.blocking.push(
      `No third party with identification ${ref.identification} (branch ${
        ref.branch_office ?? 0
      }) in this account. Create it first with siigo_create_party.`,
    );
    return undefined;
  }
  const p = found[0];
  if (p.active === false)
    plan.warnings.push(`The ${role} ${partyName(p)} is inactive in Siigo.`);
  return p;
}

async function checkTaxes(ids: number[], plan: Plan): Promise<void> {
  if (!ids.length) return;
  const list = await taxes();
  for (const id of new Set(ids)) {
    const t = list.find((x) => x.id === id);
    if (!t)
      plan.blocking.push(
        `Tax id ${id} does not exist in this account (siigo_catalog taxes).`,
      );
    else if (t.active === false)
      plan.blocking.push(`Tax ${id} (${t.name}) is inactive in this account.`);
  }
}

async function describeTaxes(ids: number[] | undefined): Promise<string> {
  if (!ids?.length) return 'no taxes';
  const list = await taxes();
  return ids
    .map((id) => {
      const t = list.find((x) => x.id === id);
      return t ? `${t.name} (${t.type} ${t.percentage}%)` : `tax ${id}`;
    })
    .join(', ');
}

async function checkPayments(
  kind: DocumentKind,
  pays: Array<{ id: number; value: number; due_date?: string }>,
  plan: Plan,
): Promise<string[]> {
  const from = KINDS[kind].paymentsFrom;
  const list = from ? await paymentTypes(from) : [];
  return pays.map((p) => {
    const t = list.find((x) => x.id === p.id);
    if (!t)
      plan.warnings.push(
        `Payment type ${p.id} is not in this account's ${from} payment types; Siigo may refuse it.`,
      );
    else if (t.active === false)
      plan.blocking.push(`Payment type ${p.id} (${t.name}) is inactive.`);
    else if (t.due_date && !p.due_date)
      plan.blocking.push(
        `Payment type ${p.id} (${t.name}) is a credit with a due date: give payments[].due_date.`,
      );
    return `${t?.name ?? `payment type ${p.id}`}: ${cop(p.value)}${
      p.due_date ? ` · due ${p.due_date}` : ''
    }`;
  });
}

async function checkCostCenter(
  dt: DocumentType | undefined,
  costCenter: number | undefined,
  plan: Plan,
): Promise<void> {
  if (dt?.cost_center_mandatory && costCenter === undefined)
    plan.blocking.push(
      `Document type ${dt.id} (${dt.name}) requires a cost_center (siigo_catalog cost_centers).`,
    );
  if (costCenter !== undefined) {
    const list = await costCenters();
    const c = list.find((x) => x.id === costCenter);
    if (!c)
      plan.blocking.push(
        `Cost center ${costCenter} does not exist in this account.`,
      );
    else if (c.active === false)
      plan.blocking.push(`Cost center ${costCenter} (${c.name}) is inactive.`);
  }
}

/** Look in Siigo for a document this one would duplicate. Lists that filter
 *  by creation date are read from a window before the document's date; the
 *  purchase and support-document lists ignore filters, so only their first
 *  pages can be read. Either way the preview says what was covered. */
async function scanSiigo(
  kind: DocumentKind,
  payload: AnyPayload,
  reference: string | undefined,
  plan: Plan,
): Promise<void> {
  const cfg = loadConfig();
  const info = KINDS[kind];
  const natural = naturalKeys(kind, payload as Record<string, unknown>).length;
  if (!natural && !reference) {
    plan.duplicateCheck.push(
      info.idempotency
        ? 'Siigo: the request carries an Idempotency-Key derived from this exact content, ' +
            'so sending the same document again returns the one already created.'
        : 'Siigo: nothing to match on. Give a reference to make this document findable.',
    );
    return;
  }
  if (cfg.duplicateScanPages === 0) {
    plan.duplicateCheck.push(
      'Siigo: not checked (SIIGO_MCP_DUPLICATE_SCAN_PAGES=0).',
    );
    return;
  }
  const query: Record<string, string | number> = { page_size: 100 };
  if (info.filtersByCreated)
    query.created_start = addDays(
      [payload.date, todayInColombia()].sort()[0],
      -45,
    );
  let scanned = 0;
  let total: number | undefined;
  for (let page = 1; page <= cfg.duplicateScanPages; page++) {
    const p = await getPage<DocumentRecord>(info.path, { ...query, page });
    total = p.total;
    scanned += p.results.length;
    const hit = p.results.find((d) =>
      matchesExisting(kind, payload as Record<string, unknown>, reference, d),
    );
    if (hit) {
      plan.blocking.push(
        `DUPLICATE: Siigo already has ${hit.name ?? hit.id} (id ${hit.id}, dated ${
          hit.date ?? '?'
        }) for this ${
          reference ? `reference or ` : ''
        }${kind === 'purchase' ? 'supplier invoice' : kind === 'support_document' ? 'supplier receipt' : 'document'}. Nothing will be created.`,
      );
      return;
    }
    if (!p.results.length || (total !== undefined && scanned >= total)) break;
  }
  const complete = total !== undefined && scanned >= total;
  plan.duplicateCheck.push(
    `Siigo: no match in ${scanned} ${info.label}s${
      info.filtersByCreated
        ? ` created since ${query.created_start}`
        : ' (the most recent pages)'
    }${complete ? ', all of them.' : ` of ${total ?? '?'}: not exhaustive.`}`,
  );
}

function checkLedger(plan: Plan): void {
  const conflicts = ledger().conflicts(plan.keys);
  for (const a of conflicts) plan.blocking.push(describeConflict(a));
  if (!conflicts.length)
    plan.duplicateCheck.push(
      'Local ledger: not created from this connector before (same content, reference or supplier number).',
    );
}

function describeConflict(a: Attempt): string {
  return a.status === 'unknown'
    ? `An earlier attempt to create this ${a.kind} (attempt ${a.attempt}, ${a.at}) ended ` +
        'with an UNKNOWN outcome: Siigo may have created it. Check in Siigo (siigo_list_documents) ' +
        'and tell the person you work for what you found. Settling the attempt is their step, at ' +
        "their own terminal (the connector's README, 'When the outcome is unknown'); do not do it " +
        'yourself. Until then nothing is sent.'
    : `DUPLICATE: this connector already created it: ${a.name ?? a.id} (id ${a.id}, attempt ${a.attempt}, ${a.at}).`;
}

/** The exact payload a document becomes, and its fingerprint. No network:
 *  the confirming call recomputes it from its own arguments and must land on
 *  the fingerprint the preview was approved under. */
export function buildDocument(
  kind: DocumentKind,
  input: unknown,
  reference?: string,
): { payload: AnyPayload; fingerprint: string } {
  const cfg = loadConfig();
  if (reference !== undefined && !REFERENCE_PATTERN.test(reference))
    throw new Error(
      'reference: 1 to 60 characters, letters, digits and . _ : / # - only.',
    );
  const parsed = SCHEMAS[kind].safeParse(input);
  if (!parsed.success)
    throw new Error(
      `The ${KINDS[kind].label} is not valid: ${parsed.error.issues
        .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
        .join('; ')}`,
    );
  const payload = {
    ...parsed.data,
    observations: withReference(
      (parsed.data as { observations?: string }).observations,
      reference,
    ),
  } as AnyPayload;
  if (payload.observations === undefined)
    delete (payload as { observations?: string }).observations;
  if (payload.observations && payload.observations.length > 4000)
    throw new Error(
      'observations plus the reference marker exceed 4,000 characters.',
    );
  return {
    payload,
    fingerprint: fingerprint({
      environment: cfg.environment,
      username: cfg.username.toLowerCase(),
      kind,
      payload,
    }),
  };
}

/** Validate, resolve and describe a document without sending anything. */
export async function preparePlan(
  kind: DocumentKind,
  input: unknown,
  reference?: string,
): Promise<Plan> {
  const cfg = loadConfig();
  const { payload, fingerprint: fp } = buildDocument(kind, input, reference);
  const keys = [
    contentKey(kind, fp),
    ...naturalKeys(kind, payload as Record<string, unknown>),
    ...(reference ? [referenceKey(kind, reference)] : []),
  ];
  const plan: Plan = {
    kind,
    environment: cfg.environment,
    username: cfg.username,
    payload,
    reference,
    fingerprint: fp,
    idempotencyKey: KINDS[kind].idempotency ? idempotencyKey(fp) : undefined,
    keys,
    summary: [],
    blocking: [],
    warnings: [],
    duplicateCheck: [],
  };
  plan.blocking.push(...decimalsProblems(kind, payload));

  const dt = await checkDocumentType(kind, payload.document.id, plan);
  plan.summary.push(
    `Document type: ${payload.document.id}${
      dt
        ? ` · ${dt.name} (${dt.type}${
            dt.electronic_type ? `, ${dt.electronic_type}` : ''
          })`
        : ''
    }`,
    `Date:          ${payload.date}`,
  );
  if (payload.date > addDays(todayInColombia(), 0))
    plan.warnings.push(`The date ${payload.date} is in the future.`);

  switch (kind) {
    case 'invoice':
      await describeInvoice(payload as InvoicePayload, dt, plan);
      break;
    case 'purchase':
    case 'support_document':
      await describePurchase(
        kind,
        payload as PurchasePayload | SupportDocumentPayload,
        dt,
        plan,
      );
      break;
    case 'journal':
      await describeJournal(payload as JournalPayload, dt, plan);
      break;
    case 'payment_receipt':
      await describePaymentReceipt(payload as PaymentReceiptPayload, dt, plan);
      break;
  }
  if (payload.observations)
    plan.summary.push(
      `Observations:  ${payload.observations.replace(/\n/g, ' / ')}`,
    );

  checkLedger(plan);
  if (!plan.blocking.length) await scanSiigo(kind, payload, reference, plan);
  return plan;
}

async function describeInvoice(
  p: InvoicePayload,
  dt: DocumentType | undefined,
  plan: Plan,
): Promise<void> {
  const customer = await checkParty(p.customer, 'customer', plan);
  plan.summary.push(
    `Customer:      ${customer ? partyName(customer) : '?'} · ${p.customer.identification}`,
  );
  const sellers = await users();
  const seller = sellers.find((u) => u.id === p.seller);
  if (!seller)
    plan.warnings.push(
      `Seller ${p.seller} is not among this account's users (siigo_catalog users).`,
    );
  else if (seller.active === false)
    plan.blocking.push(`Seller ${p.seller} is inactive.`);
  plan.summary.push(
    `Seller:        ${seller ? `${seller.first_name ?? ''} ${seller.last_name ?? ''}`.trim() : p.seller}`,
  );
  await checkCostCenter(dt, p.cost_center, plan);
  await itemsAndTotals(
    p.items,
    [...(p.retentions ?? [])],
    p.payments,
    'invoice',
    plan,
  );
  const electronic =
    dt?.electronic_type && dt.electronic_type !== 'NoElectronic';
  plan.summary.push(
    `DIAN:          ${
      p.stamp.send
        ? 'SENT to the DIAN on creation. Once accepted it cannot be edited or deleted, only annulled with a credit note.'
        : electronic
          ? 'not sent now (stamp.send false): it stays pending until sent from Siigo Nube.'
          : 'not an electronic document type.'
    }`,
    `Email:         ${p.mail.send ? 'emailed to the customer' : 'not emailed'}`,
  );
}

async function itemsAndTotals(
  items: Array<{
    type?: string;
    code: string;
    description?: string;
    quantity: number;
    price: number;
    discount?: number;
    taxes?: Array<{ id: number }>;
  }>,
  retentions: Array<{ id: number }>,
  payments: Array<{ id: number; value: number; due_date?: string }>,
  kind: DocumentKind,
  plan: Plan,
  discountType: 'Percentage' | 'Value' = 'Value',
): Promise<void> {
  await checkTaxes(
    [
      ...items.flatMap((i) => (i.taxes ?? []).map((t) => t.id)),
      ...retentions.map((r) => r.id),
    ],
    plan,
  );
  plan.summary.push('Items:');
  for (const it of items)
    plan.summary.push(
      `  · ${it.type ? `${it.type} ` : ''}${it.code}${it.description ? ` "${it.description}"` : ''}: ${
        it.quantity
      } × ${cop(it.price)}${
        it.discount
          ? ` − ${discountType === 'Percentage' ? `${it.discount}%` : cop(it.discount)}`
          : ''
      } · ${await describeTaxes(it.taxes?.map((t) => t.id))}`,
    );
  if (retentions.length)
    plan.summary.push(
      `Retentions:    ${await describeTaxes(retentions.map((r) => r.id))}`,
    );
  const est = estimateTotal(items, await taxes(), discountType);
  plan.summary.push(
    `Total (est.):  ${cop(est.total)} = subtotal ${cop(est.subtotal)} + taxes ${cop(
      est.added,
    )} − withholdings ${cop(est.withheld)}${
      est.unestimated.length
        ? ` (does not include: ${est.unestimated.join(', ')})`
        : ''
    }`,
  );
  plan.summary.push('Payments:');
  for (const line of await checkPayments(kind, payments, plan))
    plan.summary.push(`  · ${line}`);
  const paid = sumValues(payments);
  if (
    !est.unestimated.length &&
    !retentions.length &&
    Math.abs(paid - est.total) > 0.01
  )
    plan.warnings.push(
      `Payments add up to ${cop(paid)} but the estimated total is ${cop(est.total)}. Siigo ` +
        'refuses a document whose payments differ from its total (invalid_total_payments).',
    );
}

async function describePurchase(
  kind: 'purchase' | 'support_document',
  p: PurchasePayload | SupportDocumentPayload,
  dt: DocumentType | undefined,
  plan: Plan,
): Promise<void> {
  const supplier = await checkParty(p.supplier, 'supplier', plan);
  const number =
    kind === 'purchase'
      ? (p as PurchasePayload).provider_invoice
      : (p as SupportDocumentPayload).supplier_receipt_number;
  plan.summary.push(
    `Supplier:      ${supplier ? partyName(supplier) : '?'} · ${p.supplier.identification}`,
    `${kind === 'purchase' ? 'Supplier inv.:' : 'Receipt no.:  '} ${number.prefix}-${number.number}`,
  );
  await checkCostCenter(dt, p.cost_center, plan);
  await itemsAndTotals(
    p.items,
    p.retentions ?? [],
    p.payments,
    kind,
    plan,
    p.discount_type,
  );
  if (kind === 'support_document') {
    const s = (p as SupportDocumentPayload).stamp.send;
    plan.summary.push(
      `DIAN:          ${
        s
          ? 'SENT to the DIAN on creation (electronic support document).'
          : dt?.electronic_type === 'Electronic'
            ? 'not sent now (stamp.send false).'
            : 'not an electronic document type.'
      }`,
    );
  }
}

async function describeJournal(
  p: JournalPayload,
  dt: DocumentType | undefined,
  plan: Plan,
): Promise<void> {
  const b = journalBalance(p.items);
  if (!b.balanced)
    plan.blocking.push(
      `Debits (${cop(b.debit)}) and credits (${cop(b.credit)}) differ: a journal must balance.`,
    );
  const parties = new Map<
    string,
    { identification: string; branch_office?: number }
  >();
  for (const it of p.items)
    if (it.customer)
      parties.set(
        `${it.customer.identification}/${it.customer.branch_office ?? 0}`,
        it.customer,
      );
  const names = new Map<string, string>();
  const toCheck = [...parties.entries()].slice(0, 5);
  for (const [k, ref] of toCheck) {
    const found = await checkParty(ref, 'third party', plan);
    if (found) names.set(k, partyName(found));
  }
  if (parties.size > toCheck.length)
    plan.warnings.push(
      `Only the first ${toCheck.length} of ${parties.size} third parties were checked; Siigo checks the rest.`,
    );
  if (
    dt?.cost_center_mandatory &&
    p.items.some((i) => i.cost_center === undefined)
  )
    plan.blocking.push(
      `Document type ${dt.id} (${dt.name}) requires a cost_center on every line.`,
    );
  plan.summary.push('Lines:');
  for (const it of p.items) {
    const k = it.customer
      ? `${it.customer.identification}/${it.customer.branch_office ?? 0}`
      : '';
    plan.summary.push(
      `  · ${it.account.movement === 'Debit' ? 'Debit ' : 'Credit'} ${it.account.code}  ${cop(
        it.value,
      )}${it.customer ? ` · ${names.get(k) ?? it.customer.identification}` : ''}${
        it.description ? ` · "${it.description}"` : ''
      }`,
    );
  }
  plan.summary.push(
    `Balance:       debits ${cop(b.debit)} · credits ${cop(b.credit)}${b.balanced ? ' ✓' : ' ✗'}`,
    'Accounts:      Siigo has no chart-of-accounts endpoint; it checks each account code on creation (invalid_account).',
  );
}

async function describePaymentReceipt(
  p: PaymentReceiptPayload,
  dt: DocumentType | undefined,
  plan: Plan,
): Promise<void> {
  const supplier = await checkParty(p.supplier, 'supplier', plan);
  plan.summary.push(
    `Supplier:      ${supplier ? partyName(supplier) : '?'} · ${p.supplier.identification}`,
    `Type:          ${p.type}`,
  );
  await checkCostCenter(dt, p.cost_center, plan);
  const items = p.items ?? [];
  if (p.type === 'DebtPayment') {
    if (!items.length || items.some((i) => !i.due))
      plan.blocking.push(
        'A DebtPayment needs items, each with the due (debt) it pays.',
      );
    if (!p.payment)
      plan.blocking.push('A DebtPayment needs payment {id, value}.');
  }
  if (p.type === 'AdvancePayment') {
    if (!p.payment)
      plan.blocking.push('An AdvancePayment needs payment {id, value}.');
    if (items.length) plan.blocking.push('An AdvancePayment takes no items.');
  }
  // No natural key here: two partial payments of the same debt are legitimate,
  // and Siigo itself refuses to pay a debt already settled (invalid_reference).
  // A reference is what lets a retry of THIS payment be recognised.
  if (!plan.reference && p.type !== 'Detailed')
    plan.warnings.push(
      'Siigo ignores Idempotency-Key on payment receipts: give a reference so a retry of ' +
        'this payment is recognised instead of paying twice.',
    );
  if (p.type === 'Detailed') {
    if (!items.length || items.some((i) => !i.account))
      plan.blocking.push(
        'A Detailed receipt needs items, each with an account.',
      );
    else {
      const b = journalBalance(
        items.map((i) => ({ account: i.account!, value: i.value })),
      );
      if (!b.balanced)
        plan.blocking.push(
          `Debits (${cop(b.debit)}) and credits (${cop(b.credit)}) differ.`,
        );
    }
  }
  if (items.length) plan.summary.push('Items:');
  for (const it of items)
    plan.summary.push(
      `  · ${
        it.due
          ? `pays ${it.due.prefix}-${it.due.consecutive} installment ${it.due.quote}`
          : it.account
            ? `${it.account.movement} ${it.account.code}`
            : 'line'
      }: ${cop(it.value)}${it.description ? ` · "${it.description}"` : ''}`,
    );
  if (p.payment) {
    const [line] = await checkPayments('payment_receipt', [p.payment], plan);
    plan.summary.push(`Paid from:     ${line}`);
    if (
      p.type === 'DebtPayment' &&
      Math.abs(sumValues(items) - p.payment.value) > 0.01
    )
      plan.warnings.push(
        `The items add up to ${cop(sumValues(items))} and the payment is ${cop(
          p.payment.value,
        )}.`,
      );
  }
}

// ── Sending a write ──────────────────────────────────────────────────────────

export interface Created {
  id: string;
  name?: string;
  total?: number;
  stamp?: { status?: string; cufe?: string; errors?: unknown };
  public_url?: string;
  raw: DocumentRecord;
}

/** Send exactly the planned payload. The ledger entry is written first, so a
 *  crash or a timeout leaves a trace that blocks a blind retry. */
export async function executePlan(plan: Plan): Promise<Created> {
  const cfg = loadConfig();
  if (cfg.environment !== plan.environment || cfg.username !== plan.username)
    throw new Error(
      'The configured account changed since the preview. Nothing was sent.',
    );
  const l = ledger();
  // Re-checked at the last moment: a parallel confirmation of the same
  // document may have gone out since the preview.
  const conflicts = l.conflicts(plan.keys);
  if (conflicts.length) throw new Error(describeConflict(conflicts[0]));
  const attempt = l.begin(plan.kind, plan.keys);
  let doc: DocumentRecord;
  try {
    doc = await request<DocumentRecord>('POST', KINDS[plan.kind].path, {
      body: plan.payload,
      idempotencyKey: plan.idempotencyKey,
    });
  } catch (err) {
    const unknown =
      !(err instanceof SiigoApiError) || err.outcome === 'unknown';
    l.settle(attempt, unknown ? 'unknown' : 'failed', {
      note: err instanceof Error ? err.message.slice(0, 300) : undefined,
    });
    if (unknown && !(err instanceof SiigoApiError))
      throw new Error(
        `OUTCOME UNKNOWN — the request failed without an answer from Siigo (${
          err instanceof Error ? err.message : String(err)
        }). Look for the document before trying again (attempt ${attempt}).`,
      );
    throw err;
  }
  l.settle(attempt, 'created', { id: doc?.id, name: doc?.name });
  return {
    id: doc?.id,
    name: doc?.name,
    total: typeof doc?.total === 'number' ? doc.total : undefined,
    stamp: doc?.stamp as Created['stamp'],
    public_url:
      typeof doc?.public_url === 'string' ? doc.public_url : undefined,
    raw: doc,
  };
}

// ── Third party writes ───────────────────────────────────────────────────────

export interface PartyPlan {
  environment: Environment;
  username: string;
  payload: PartyPayload;
  fingerprint: string;
  summary: string[];
  blocking: string[];
  warnings: string[];
  existing?: PartyRecord;
}

export function buildParty(input: unknown): {
  payload: PartyPayload;
  fingerprint: string;
} {
  const cfg = loadConfig();
  const parsed = partySchema.safeParse(input);
  if (!parsed.success)
    throw new Error(
      `The third party is not valid: ${parsed.error.issues
        .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
        .join('; ')}`,
    );
  return {
    payload: parsed.data,
    fingerprint: fingerprint({
      environment: cfg.environment,
      username: cfg.username.toLowerCase(),
      kind: 'party',
      payload: parsed.data,
    }),
  };
}

export async function preparePartyPlan(input: unknown): Promise<PartyPlan> {
  const cfg = loadConfig();
  const { payload, fingerprint: fp } = buildParty(input);
  const plan: PartyPlan = {
    environment: cfg.environment,
    username: cfg.username,
    payload,
    fingerprint: fp,
    summary: [],
    blocking: [],
    warnings: [],
  };
  if (payload.person_type === 'Person' && payload.name.length !== 2)
    plan.warnings.push(
      'A person goes as two names: [first names, last names]. One string may be refused or split wrongly.',
    );
  if (payload.person_type === 'Company' && payload.name.length !== 1)
    plan.blocking.push(
      'A company goes as one name: the legal name, as a single string.',
    );
  const existing = await findParty(
    payload.identification,
    payload.branch_office ?? 0,
  );
  if (existing.length) {
    plan.existing = existing[0];
    plan.blocking.push(
      `Already exists: ${partyName(existing[0])} (id ${existing[0].id}). Nothing to create; use it as it is or update it in Siigo Nube.`,
    );
  }
  plan.summary.push(
    `Type:            ${payload.type} · ${payload.person_type}`,
    `Identification:  id type ${payload.id_type} · ${payload.identification}${
      payload.check_digit ? `-${payload.check_digit}` : ''
    } · branch ${payload.branch_office ?? 0}${payload.check_digit ? '' : ' (Siigo computes the check digit)'}`,
    `Name:            ${payload.name.join(' | ')}${
      payload.commercial_name
        ? ` · commercial name ${payload.commercial_name}`
        : ''
    }`,
    `Address:         ${payload.address.address} · city ${payload.address.city.city_code}, state ${payload.address.city.state_code}, ${payload.address.city.country_code}`,
    `Contacts:        ${payload.contacts
      .map(
        (c) =>
          `${c.first_name} ${c.last_name ?? ''}`.trim() +
          (c.email ? ` <${c.email}>` : ''),
      )
      .join('; ')}`,
    `Fiscal:          VAT responsible ${
      payload.vat_responsible === undefined
        ? 'not given'
        : payload.vat_responsible
          ? 'yes'
          : 'no'
    }${
      payload.fiscal_responsibilities?.length
        ? ` · ${payload.fiscal_responsibilities.map((f) => f.code).join(', ')}`
        : ''
    }`,
  );
  return plan;
}

export async function executePartyPlan(
  plan: PartyPlan,
): Promise<{ party: PartyRecord; alreadyExisted: boolean }> {
  const cfg = loadConfig();
  if (cfg.environment !== plan.environment || cfg.username !== plan.username)
    throw new Error(
      'The configured account changed since the preview. Nothing was sent.',
    );
  try {
    const party = await request<PartyRecord>('POST', '/v1/customers', {
      body: plan.payload,
    });
    return { party, alreadyExisted: false };
  } catch (err) {
    // Created by someone else between the preview and now: Siigo answers
    // already_exists, and the existing record is what the caller needs.
    if (err instanceof SiigoApiError && err.hasCode('already_exists')) {
      const [party] = await findParty(
        plan.payload.identification,
        plan.payload.branch_office ?? 0,
      );
      if (party) return { party, alreadyExisted: true };
    }
    if (err instanceof SiigoApiError && err.outcome === 'unknown')
      throw new Error(
        'OUTCOME UNKNOWN — Siigo did not answer whether the third party was created. Look ' +
          `for it with siigo_find_party ${plan.payload.identification} before trying again ` +
          '(a second create of one that exists is refused by Siigo with already_exists).',
      );
    throw err;
  }
}
