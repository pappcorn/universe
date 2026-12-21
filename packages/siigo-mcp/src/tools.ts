// MCP tool registration. Tools are thin wrappers over core.ts: validate input,
// call core, format a readable result with ids and names included.
//
// Transport-agnostic: nothing here reads process.env or knows whether it is
// serving stdio.
//
// Every write goes through the confirmation gate (gate.ts): a preview first,
// a single-use token second. Every write also names the environment it means
// to write to, and is refused when that is not the one configured, so the
// assistant has to say out loud "production" before it touches real books.
// Nothing deletes, edits or annuls, and nothing runs on its own.

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import {
  accountGroups,
  costCenters,
  DOCUMENT_TYPE_CODES,
  documentTypes,
  PAYMENT_TYPE_DOCUMENTS,
  paymentTypes,
  productByCode,
  productsPage,
  taxes,
  users,
} from './catalog';
import { date as dateSchema, KINDS, SCHEMAS, partySchema } from './documents';
import type { DocumentKind, ReadableKind } from './documents';
import { loadConfig, type Environment } from './config';
import {
  buildDocument,
  buildParty,
  describeParty,
  environmentBanner,
  executePartyPlan,
  executePlan,
  findParty,
  getDocument,
  listDocuments,
  preparePartyPlan,
  preparePlan,
  whoami,
  type PartyPlan,
  type Plan,
} from './core';
import { ConfirmationGate, refusal } from './gate';

type TextResult = { content: Array<{ type: 'text'; text: string }> };

function ok(text: string): TextResult {
  return { content: [{ type: 'text', text }] };
}

function fail(err: unknown): TextResult {
  const msg = err instanceof Error ? err.message : String(err);
  return { content: [{ type: 'text', text: `ERROR: ${msg}` }] };
}

const CONFIRM_INSTRUCTIONS =
  'This is a PREVIEW. Nothing has been written to Siigo. Show the person you work for the ' +
  'document above and get an explicit yes. Then call this tool again with the SAME ' +
  'arguments plus confirm_token. Do not confirm on their behalf. If anything changes, ' +
  'preview again.';

const WRITE_RULES =
  'WRITES TO THE COMPANY BOOKS in Siigo (and, for electronic documents with stamp.send, to ' +
  'the DIAN); this connector cannot delete, edit or annul it afterwards. Two-phase: called ' +
  'without confirm_token it writes nothing and returns a preview (the document resolved ' +
  'against the account, local checks, the duplicate check) plus a single-use confirm_token; ' +
  'show the preview to the human and call again with the same arguments and the token ONLY ' +
  'after their explicit yes. Never confirm on your own. `environment` must name where the ' +
  'connector is configured to write (siigo_whoami); a mismatch is refused. Ids (document ' +
  'types, taxes, payment types, sellers, cost centers) are per account: read them with ' +
  'siigo_catalog, never guess or copy them from another account.';

const environmentArg = z
  .enum(['sandbox', 'production'])
  .describe(
    'Where you intend to write. Must match the configured environment (siigo_whoami).',
  );

const referenceArg = z
  .string()
  .optional()
  .describe(
    'Optional id of what this document comes from (a row, a source file, an order), up to ' +
      '60 characters. It goes into observations as "[ref <reference>]" and the connector ' +
      'refuses a second document with the same reference. Strongly recommended for batches.',
  );

const confirmArg = z
  .string()
  .optional()
  .describe(
    'Omit on the first call. Pass the token from the preview ONLY after the human said yes.',
  );

function checkEnvironment(requested: Environment): void {
  const cfg = loadConfig();
  if (requested !== cfg.environment)
    throw new Error(
      `REFUSED — you asked to write to ${requested}, but this connector is configured for ` +
        `${cfg.environment} (${environmentBanner(cfg.environment)}). Nothing was sent. ` +
        'Change the configuration if the target is really meant to change.',
    );
}

function renderPreview(
  title: string,
  env: Environment,
  username: string,
  summary: string[],
  blocking: string[],
  warnings: string[],
  extra: string[],
  token: string | undefined,
): string {
  return [
    `PREVIEW — ${title}`,
    '',
    `Environment: ${environmentBanner(env)}`,
    `Account:     API user ${username}`,
    '',
    ...summary,
    ...(extra.length ? ['', ...extra] : []),
    ...(warnings.length
      ? ['', 'Warnings:', ...warnings.map((w) => `  ! ${w}`)]
      : []),
    ...(blocking.length
      ? [
          '',
          'CANNOT BE CREATED as it is:',
          ...blocking.map((b) => `  ✗ ${b}`),
          '',
          'No confirm_token was issued. Fix the document and preview again.',
        ]
      : ['', CONFIRM_INSTRUCTIONS, `confirm_token: ${token}`]),
  ].join('\n');
}

function renderDocument(doc: Record<string, unknown>): string {
  return JSON.stringify(doc, null, 2);
}

export function registerTools(
  server: McpServer,
  gate: ConfirmationGate = new ConfirmationGate(),
): void {
  // ── whoami ────────────────────────────────────────────────────────────────
  server.registerTool(
    'siigo_whoami',
    {
      description:
        'Verify the Siigo credential by signing in, and say where this connector writes: the ' +
        'environment (sandbox or production), the API user, where the credential came from ' +
        'and the local ledger of documents it created. Never prints the access key. Call it ' +
        'before the first write of a session.',
      inputSchema: {},
    },
    async () => {
      try {
        const w = await whoami();
        return ok(
          [
            `environment: ${w.environment}`,
            `             ${environmentBanner(w.environment)}`,
            `API user:    ${w.username}`,
            `credential:  ${w.source}`,
            `pace:        at most ${w.ratePerMinute} requests a minute (Siigo's limit for this environment)`,
            `ledger:      ${w.ledger}`,
            '',
            `Every write must say environment: "${w.environment}".`,
          ].join('\n'),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  // ── catalogs ──────────────────────────────────────────────────────────────
  server.registerTool(
    'siigo_catalog',
    {
      description:
        "Read the account's catalogs, the ids every document needs: document_types (by type: " +
        'FV sales invoice, NC credit note, FC purchase, DS support document, CC journal, RC ' +
        'cash receipt, RP payment receipt), taxes (IVA, withholdings...), payment_types (for ' +
        'FV, NC, RC, or FC, which also serves support documents and payment receipts), ' +
        'cost_centers, users (sellers), account_groups (inventory groups) and products (one ' +
        'by code, or a page). Ids are per account. Siigo has no chart-of-accounts (PUC) ' +
        'endpoint. Read-only. Inactive entries are hidden unless include_inactive.',
      inputSchema: {
        kind: z.enum([
          'document_types',
          'taxes',
          'payment_types',
          'cost_centers',
          'users',
          'account_groups',
          'products',
        ]),
        type: z
          .enum(DOCUMENT_TYPE_CODES)
          .optional()
          .describe('document_types: which type. Required for that kind.'),
        document_type: z
          .enum(PAYMENT_TYPE_DOCUMENTS)
          .optional()
          .describe(
            'payment_types: for which document. Required for that kind.',
          ),
        code: z.string().optional().describe('products: one product by code.'),
        page: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('products: page of 100.'),
        include_inactive: z.boolean().optional(),
      },
    },
    async (args) => {
      try {
        const all = args.include_inactive === true;
        const keep = <T extends { active?: boolean }>(xs: T[]) =>
          all ? xs : xs.filter((x) => x.active !== false);
        const flag = (a?: boolean) => (a === false ? ' · INACTIVE' : '');
        let lines: string[];
        switch (args.kind) {
          case 'document_types': {
            if (!args.type)
              throw new Error('Give type (FV, NC, FC, DS, CC, RC or RP).');
            lines = keep(await documentTypes(args.type)).map(
              (d) =>
                `${d.id}\t${d.type}-${d.code ?? '?'} ${d.name ?? ''}${
                  d.description && d.description !== d.name
                    ? ` (${d.description})`
                    : ''
                }${d.electronic_type ? ` · ${d.electronic_type}` : ''}${
                  d.cost_center_mandatory ? ' · cost center required' : ''
                }${flag(d.active)}`,
            );
            break;
          }
          case 'taxes':
            lines = keep(await taxes()).map(
              (t) =>
                `${t.id}\t${t.name} · ${t.type} ${t.percentage}%${flag(t.active)}`,
            );
            break;
          case 'payment_types': {
            if (!args.document_type)
              throw new Error('Give document_type (FV, NC, RC or FC).');
            lines = keep(await paymentTypes(args.document_type)).map(
              (p) =>
                `${p.id}\t${p.name} · ${p.type}${p.due_date ? ' · has due date (credit)' : ''}${flag(
                  p.active,
                )}`,
            );
            break;
          }
          case 'cost_centers':
            lines = keep(await costCenters()).map(
              (c) =>
                `${c.id}\t${c.code ?? ''} ${c.name ?? ''}${flag(c.active)}`,
            );
            break;
          case 'users':
            lines = keep(await users()).map(
              (u) =>
                `${u.id}\t${`${u.first_name ?? ''} ${u.last_name ?? ''}`.trim()}${
                  u.email ? ` <${u.email}>` : ''
                }${flag(u.active)}`,
            );
            break;
          case 'account_groups':
            lines = keep(await accountGroups()).map(
              (g) => `${g.id}\t${g.name}${flag(g.active)}`,
            );
            break;
          case 'products': {
            const fmt = (p: Awaited<ReturnType<typeof productByCode>>) =>
              p
                ? `${p.code}\t${p.name ?? ''} · ${p.type ?? '?'} · taxes: ${
                    (p.taxes ?? [])
                      .map((t) => `${t.id} ${t.name}`)
                      .join(', ') || 'none'
                  }${flag(p.active)}`
                : '';
            if (args.code) {
              const p = await productByCode(args.code);
              lines = p ? [fmt(p)] : [];
            } else {
              const page = await productsPage(args.page ?? 1);
              lines = keep(page.results).map(fmt);
              lines.push(
                `(page ${args.page ?? 1} · ${page.total ?? '?'} products in total)`,
              );
            }
            break;
          }
        }
        return ok(lines.length ? lines.join('\n') : 'Nothing found.');
      } catch (err) {
        return fail(err);
      }
    },
  );

  // ── third parties ─────────────────────────────────────────────────────────
  server.registerTool(
    'siigo_find_party',
    {
      description:
        'Find a third party (tercero: customer, supplier or other) by its identification, ' +
        'the NIT or ID number WITHOUT the check digit. Exact matches only. Read-only. Use it ' +
        'before creating one, and to get the party a document will point at.',
      inputSchema: {
        identification: z.string().min(1).max(50),
        branch_office: z.number().int().min(0).max(999).optional(),
      },
    },
    async ({ identification, branch_office }) => {
      try {
        const found = await findParty(identification, branch_office);
        if (!found.length)
          return ok(
            `No third party with identification ${identification} in this account.`,
          );
        return ok(found.map(describeParty).join('\n\n'));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'siigo_create_party',
    {
      description:
        'Create a third party (customer, supplier or other). ' +
        WRITE_RULES +
        ' Refused when one with the same identification and branch already exists. Siigo ' +
        "computes the NIT check digit. Use the party's RUT for every field.",
      inputSchema: {
        environment: environmentArg,
        party: partySchema,
        confirm_token: confirmArg,
      },
    },
    async (args) => {
      try {
        checkEnvironment(args.environment);
        if (args.confirm_token) {
          const { fingerprint } = buildParty(args.party);
          const claim = gate.claim<PartyPlan>(
            'create_party',
            args.confirm_token,
            fingerprint,
          );
          if (claim.verdict !== 'ok') return ok(refusal(claim.verdict));
          const { party, alreadyExisted } = await executePartyPlan(
            claim.payload!,
          );
          return ok(
            [
              alreadyExisted
                ? 'NOT CREATED — it was created by someone else after the preview. The existing record:'
                : `CREATED in ${claim.payload!.environment}:`,
              describeParty(party),
            ].join('\n'),
          );
        }
        const plan = await preparePartyPlan(args.party);
        const token = plan.blocking.length
          ? undefined
          : gate.issue('create_party', plan.fingerprint, plan);
        return ok(
          renderPreview(
            'create a third party in Siigo',
            plan.environment,
            plan.username,
            plan.summary,
            plan.blocking,
            plan.warnings,
            [
              '──── exactly what will be sent ────',
              JSON.stringify(plan.payload, null, 2),
              '───────────────────────────────────',
            ],
            token,
          ),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  // ── reading documents ─────────────────────────────────────────────────────
  const readable = z.enum([
    'invoice',
    'purchase',
    'support_document',
    'journal',
    'payment_receipt',
    'credit_note',
    'voucher',
  ]);

  server.registerTool(
    'siigo_list_documents',
    {
      description:
        'List documents of one kind, newest first as Siigo returns them: id, name, date, ' +
        'third party, total, balance, observations. Read-only. Use it to check whether a ' +
        'document already exists before creating it, and after any write whose outcome was ' +
        'unknown. Siigo filters invoices, journals, payment receipts, credit notes and cash ' +
        'receipts by created_start/created_end and date_start/date_end; its purchase and ' +
        'support document lists IGNORE every filter and just page through everything.',
      inputSchema: {
        kind: readable,
        created_start: dateSchema.optional(),
        created_end: dateSchema.optional(),
        date_start: dateSchema.optional(),
        date_end: dateSchema.optional(),
        page: z.number().int().min(1).optional(),
        page_size: z.number().int().min(1).max(100).optional(),
      },
    },
    async ({ kind, ...filters }) => {
      try {
        const r = await listDocuments(kind as ReadableKind, filters);
        const head = `${KINDS[kind as ReadableKind].label}s · page ${r.page} · ${r.results.length} shown of ${
          r.total ?? '?'
        }${
          !KINDS[kind as ReadableKind].filtersByCreated &&
          (filters.created_start ||
            filters.date_start ||
            filters.created_end ||
            filters.date_end)
            ? ' · NOTE: Siigo ignored the filters for this kind'
            : ''
        }`;
        const lines = r.results.map((d) => {
          const party = (d.customer ?? d.supplier) as
            { identification?: string } | undefined;
          const num = (d.provider_invoice ?? d.supplier_receipt_number) as
            { prefix?: string; number?: string } | undefined;
          return [
            `${d.name ?? '?'}\t${d.id}`,
            `    date ${d.date ?? '?'}${party?.identification ? ` · party ${party.identification}` : ''}${
              num?.prefix ? ` · supplier no. ${num.prefix}-${num.number}` : ''
            }${typeof d.total === 'number' ? ` · total ${d.total}` : ''}${
              typeof d.balance === 'number' ? ` · balance ${d.balance}` : ''
            }${d.metadata?.created ? ` · created ${d.metadata.created}` : ''}`,
            ...(d.observations
              ? [
                  `    ${String(d.observations).replace(/\n/g, ' / ').slice(0, 200)}`,
                ]
              : []),
          ].join('\n');
        });
        return ok([head, '', ...lines].join('\n'));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'siigo_get_document',
    {
      description:
        "Read one document in full, by Siigo's id (UUID) or by its name (e.g. FV-1-123; by " +
        'name works where Siigo filters by name, invoices for sure). Includes the DIAN status ' +
        '(stamp) of electronic documents. Read-only.',
      inputSchema: { kind: readable, ref: z.string().min(1) },
    },
    async ({ kind, ref }) => {
      try {
        return ok(renderDocument(await getDocument(kind as ReadableKind, ref)));
      } catch (err) {
        return fail(err);
      }
    },
  );

  // ── creating documents ────────────────────────────────────────────────────
  const writes: Array<{ kind: DocumentKind; tool: string; text: string }> = [
    {
      kind: 'invoice',
      tool: 'siigo_create_invoice',
      text:
        'Create a sales invoice (factura de venta, document type FV). With stamp.send true ' +
        'it goes to the DIAN as an electronic invoice and can then only be annulled with a ' +
        'credit note in Siigo Nube. Payments must add up to the total Siigo computes ' +
        '(the preview estimates it). Declare every tax on every line, IVA 0% included.',
    },
    {
      kind: 'purchase',
      tool: 'siigo_create_purchase',
      text:
        'Create a purchase invoice (factura de compra, document type FC) from a supplier ' +
        "invoice. provider_invoice is the supplier's own number: Siigo accepts the same one " +
        'twice, this connector does not. Items are products, services, fixed assets or ' +
        "accounts (PUC); IVA and Retefuente go in each line's taxes. A credit payment type " +
        '(with due_date) leaves a payable that siigo_create_payment_receipt can pay.',
    },
    {
      kind: 'support_document',
      tool: 'siigo_create_support_document',
      text:
        'Create a support document (documento soporte, document type DS): a purchase from ' +
        'someone not required to invoice. Siigo creates it through its own endpoint, not ' +
        "as a purchase. supplier_receipt_number is the supplier's receipt number; the " +
        'connector refuses a second one with the same number. stamp.send true transmits an ' +
        'electronic support document to the DIAN.',
    },
    {
      kind: 'journal',
      tool: 'siigo_create_journal',
      text:
        'Create an accounting journal (comprobante contable, document type CC): debit and ' +
        'credit lines on PUC account codes, each optionally tied to a third party, a ' +
        'product or a cost center. Refused locally unless debits equal credits. Siigo checks ' +
        'the account codes on creation (there is no endpoint to list them).',
    },
    {
      kind: 'payment_receipt',
      tool: 'siigo_create_payment_receipt',
      text:
        'Create a payment receipt (recibo de pago / egreso, document type RP) to a supplier. ' +
        "DebtPayment pays a purchase's payable: items[].due is the SUPPLIER INVOICE number " +
        "(prefix and number from the purchase's provider_invoice, installment 1), not the " +
        'FC name. AdvancePayment is an advance (no items). Detailed is free accounting lines. ' +
        'Siigo ignores Idempotency-Key here: give a reference.',
    },
  ];

  for (const w of writes) {
    server.registerTool(
      w.tool,
      {
        description: `${w.text} ${WRITE_RULES}`,
        inputSchema: {
          environment: environmentArg,
          document: SCHEMAS[w.kind],
          reference: referenceArg,
          confirm_token: confirmArg,
        },
      },
      async (args) => {
        try {
          checkEnvironment(args.environment as Environment);
          const action = `create_${w.kind}`;
          if (args.confirm_token) {
            // Recomputed from these arguments, with no network call: a token
            // only spends on the exact document it was issued for.
            const { fingerprint } = buildDocument(
              w.kind,
              args.document,
              args.reference as string | undefined,
            );
            const claim = gate.claim<Plan>(
              action,
              args.confirm_token as string,
              fingerprint,
            );
            if (claim.verdict !== 'ok') return ok(refusal(claim.verdict));
            const plan = claim.payload!;
            const doc = await executePlan(plan);
            return ok(
              [
                `CREATED in ${plan.environment}: ${doc.name ?? '(no name)'} · ${KINDS[w.kind].label}`,
                `id:    ${doc.id}`,
                ...(doc.total !== undefined ? [`total: ${doc.total}`] : []),
                ...(doc.stamp?.status
                  ? [
                      `DIAN:  ${doc.stamp.status}${doc.stamp.cufe ? ` · CUFE ${doc.stamp.cufe}` : ''}`,
                    ]
                  : []),
                ...(doc.public_url ? [`link:  ${doc.public_url}`] : []),
                ...(plan.reference ? [`reference: ${plan.reference}`] : []),
              ].join('\n'),
            );
          }
          const plan = await preparePlan(
            w.kind,
            args.document,
            args.reference as string | undefined,
          );
          const token = plan.blocking.length
            ? undefined
            : gate.issue(action, plan.fingerprint, plan);
          return ok(
            renderPreview(
              `create ${/^[aeiou]/.test(KINDS[w.kind].label) ? 'an' : 'a'} ${KINDS[w.kind].label} in Siigo`,
              plan.environment,
              plan.username,
              plan.summary,
              plan.blocking,
              plan.warnings,
              [
                ...(plan.duplicateCheck.length
                  ? [
                      'Duplicate check:',
                      ...plan.duplicateCheck.map((d) => `  · ${d}`),
                      '',
                    ]
                  : []),
                '──── exactly what will be sent ────',
                JSON.stringify(plan.payload, null, 2),
                '───────────────────────────────────',
              ],
              token,
            ),
          );
        } catch (err) {
          return fail(err);
        }
      },
    );
  }
}
