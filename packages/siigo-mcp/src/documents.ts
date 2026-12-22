// What each document is: its endpoint, its document-type code, who the third
// party is, and the exact shape the connector accepts. Shapes are STRICT: a
// field Siigo would not recognise is refused, never silently dropped, because
// a dropped field is a document that differs from what the person approved.
//
// Verified against Siigo's sandbox on 2026-12-21 (see README, "What we learned
// about Siigo's API"), plus Siigo's public docs.

import { z } from 'zod';

import type { DocumentTypeCode, PaymentTypeDocument } from './catalog';

export const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'a date as YYYY-MM-DD');

const money = z.number().finite().nonnegative();

const documentRef = z.strictObject({
  id: z
    .number()
    .int()
    .positive()
    .describe(
      "Siigo's id of the document type (comprobante) in this account. From siigo_catalog " +
        'document_types. Ids are per account: never copy one from another account.',
    ),
});

const partyRef = z.strictObject({
  identification: z
    .string()
    .min(1)
    .max(50)
    .describe('NIT or ID number, WITHOUT the check digit.'),
  branch_office: z.number().int().min(0).max(999).optional(),
});

const taxRef = z.strictObject({
  id: z.number().int().positive().describe('Tax id from siigo_catalog taxes.'),
});

const currency = z.strictObject({
  code: z.string().length(3),
  exchange_rate: z.number().positive(),
});

const payment = z.strictObject({
  id: z
    .number()
    .int()
    .positive()
    .describe('Payment type id from siigo_catalog payment_types.'),
  value: money,
  due_date: date
    .optional()
    .describe('Required when that payment type has a due date (credit).'),
});

// ── Sales invoice (factura de venta, FV) ────────────────────────────────────

export const invoiceSchema = z.strictObject({
  document: documentRef,
  date,
  customer: partyRef,
  seller: z
    .number()
    .int()
    .positive()
    .describe('Seller: a Siigo user id, from siigo_catalog users.'),
  cost_center: z.number().int().positive().optional(),
  currency: currency.optional(),
  observations: z.string().max(4000).optional(),
  items: z
    .array(
      z.strictObject({
        code: z.string().min(1).describe('Product or service code in Siigo.'),
        description: z.string().max(4000).optional(),
        quantity: z.number().positive(),
        price: money,
        discount: money.optional(),
        taxes: z
          .array(taxRef)
          .optional()
          .describe(
            'Declare every tax explicitly, including IVA 0%: a product configured ' +
              'with IVA 0% in Siigo still comes back with no taxes, and a line without ' +
              'one is a different tax document.',
          ),
        warehouse: z.number().int().positive().optional(),
        seller: z.number().int().positive().optional(),
      }),
    )
    .min(1)
    .max(500),
  payments: z.array(payment).min(1),
  retentions: z.array(taxRef).optional(),
  stamp: z
    .strictObject({ send: z.boolean() })
    .describe(
      'send: true sends the invoice to the DIAN (electronic invoicing). Once accepted it ' +
        'cannot be edited or deleted, only annulled with a credit note. Required: say it.',
    ),
  mail: z
    .strictObject({ send: z.boolean() })
    .describe(
      'send: true emails the invoice to the customer. Required: say it.',
    ),
});
export type InvoicePayload = z.infer<typeof invoiceSchema>;

// ── Purchase invoice (factura de compra, FC) ────────────────────────────────

const purchaseItem = z.strictObject({
  type: z
    .enum(['Product', 'Service', 'FixedAsset', 'Account'])
    .describe(
      'Product/Service: a code from Siigo products. FixedAsset: an asset code. Account: ' +
        'a chart-of-accounts code (PUC), e.g. an expense account.',
    ),
  code: z.string().min(1),
  description: z.string().max(4000).optional(),
  quantity: z.number().positive(),
  price: money,
  discount: money.optional(),
  taxes: z
    .array(taxRef)
    .optional()
    .describe(
      'IVA and withholdings (Retefuente) of the line. Siigo adds IVA and subtracts ' +
        'withholdings from the total.',
    ),
  warehouse: z.number().int().positive().optional(),
});

export const purchaseSchema = z.strictObject({
  document: documentRef,
  date,
  supplier: partyRef,
  provider_invoice: z
    .strictObject({
      prefix: z.string().min(1).max(10),
      number: z.string().regex(/^\d+$/, 'digits only').max(20),
    })
    .describe(
      "The supplier's own invoice number. Siigo does NOT refuse a second purchase with " +
        'the same number; the connector does. It is also the key a payment receipt uses ' +
        'to pay this purchase.',
    ),
  cost_center: z.number().int().positive().optional(),
  currency: currency.optional(),
  observations: z.string().max(4000).optional(),
  discount_type: z.enum(['Percentage', 'Value']).optional(),
  items: z.array(purchaseItem).min(1).max(500),
  payments: z.array(payment).min(1),
  retentions: z.array(taxRef).optional(),
});
export type PurchasePayload = z.infer<typeof purchaseSchema>;

// ── Support document (documento soporte, DS) ────────────────────────────────

export const supportDocumentSchema = z.strictObject({
  document: documentRef,
  date,
  supplier: partyRef,
  supplier_receipt_number: z
    .strictObject({
      prefix: z.string().min(1).max(6),
      number: z.string().regex(/^\d+$/, 'digits only').max(11),
    })
    .describe(
      "The supplier's receipt (cuenta de cobro) number. The connector refuses a second " +
        'support document with the same one.',
    ),
  cost_center: z.number().int().positive().optional(),
  currency: currency.optional(),
  observations: z.string().max(4000).optional(),
  discount_type: z.enum(['Percentage', 'Value']).optional(),
  items: z.array(purchaseItem).min(1).max(500),
  payments: z.array(payment).min(1),
  retentions: z.array(taxRef).optional(),
  stamp: z
    .strictObject({ send: z.boolean() })
    .describe(
      'send: true transmits an electronic support document to the DIAN. Required: say it.',
    ),
});
export type SupportDocumentPayload = z.infer<typeof supportDocumentSchema>;

// ── Accounting journal (comprobante contable, CC) ───────────────────────────

export const journalSchema = z.strictObject({
  document: documentRef,
  date,
  observations: z.string().max(4000).optional(),
  items: z
    .array(
      z.strictObject({
        account: z.strictObject({
          code: z.string().regex(/^\d+$/, 'a PUC account code, digits only'),
          movement: z.enum(['Debit', 'Credit']),
        }),
        customer: partyRef.optional(),
        product: z
          .strictObject({
            code: z.string().min(1),
            quantity: z.number().positive(),
            warehouse: z.number().int().positive().optional(),
          })
          .optional()
          .describe('Siigo requires a product on some income accounts.'),
        cost_center: z.number().int().positive().optional(),
        description: z.string().max(4000).optional(),
        value: money,
      }),
    )
    .min(2),
});
export type JournalPayload = z.infer<typeof journalSchema>;

// ── Payment receipt (recibo de pago / egreso, RP) ───────────────────────────

export const paymentReceiptSchema = z.strictObject({
  document: documentRef,
  date,
  type: z
    .enum(['DebtPayment', 'AdvancePayment', 'Detailed'])
    .describe(
      'DebtPayment pays what is owed on purchases (items[].due). AdvancePayment is an ' +
        'advance to the supplier (no items). Detailed is free accounting lines ' +
        '(items[].account).',
    ),
  supplier: partyRef,
  cost_center: z.number().int().positive().optional(),
  currency: currency.optional(),
  observations: z.string().max(4000).optional(),
  items: z
    .array(
      z.strictObject({
        due: z
          .strictObject({
            prefix: z.string().min(1),
            consecutive: z.number().int().nonnegative(),
            quote: z.number().int().positive(),
            date: date.optional(),
          })
          .optional()
          .describe(
            'The debt being paid. For a purchase it is the SUPPLIER INVOICE number: prefix ' +
              '= provider_invoice.prefix, consecutive = provider_invoice.number, quote = the ' +
              'installment (1). Not the FC name Siigo gave the purchase.',
          ),
        account: z
          .strictObject({
            code: z.string().regex(/^\d+$/),
            movement: z.enum(['Debit', 'Credit']),
          })
          .optional(),
        tax: taxRef.optional(),
        description: z.string().max(4000).optional(),
        value: money,
      }),
    )
    .optional(),
  payment: z
    .strictObject({
      id: z
        .number()
        .int()
        .positive()
        .describe(
          'Payment type id (siigo_catalog payment_types, document FC).',
        ),
      value: money,
    })
    .optional(),
});
export type PaymentReceiptPayload = z.infer<typeof paymentReceiptSchema>;

// ── Third party (tercero: customer, supplier or other) ──────────────────────

export const partySchema = z.strictObject({
  type: z.enum(['Customer', 'Supplier', 'Other']),
  person_type: z.enum(['Person', 'Company']),
  id_type: z
    .string()
    .regex(/^[0-9A-Za-z]+$/)
    .describe(
      'DIAN id type code: "13" cédula, "31" NIT, "22" cédula de extranjería...',
    ),
  identification: z
    .string()
    .regex(/^[0-9A-Za-z]+$/, 'letters and digits only, without the check digit')
    .max(50),
  check_digit: z
    .string()
    .regex(/^\d$/)
    .optional()
    .describe('Optional: Siigo computes the NIT check digit itself.'),
  name: z
    .array(z.string().min(1).max(100))
    .min(1)
    .max(2)
    .describe(
      'Company: one string, the legal name. Person: two strings, [first names, last names].',
    ),
  commercial_name: z.string().max(100).optional(),
  branch_office: z.number().int().min(0).max(999).optional(),
  active: z.boolean().optional(),
  vat_responsible: z.boolean().optional(),
  fiscal_responsibilities: z
    .array(z.strictObject({ code: z.string().min(1) }))
    .optional()
    .describe('RUT responsibilities, e.g. [{"code":"R-99-PN"}] for none.'),
  address: z.strictObject({
    address: z.string().min(1).max(256),
    city: z.strictObject({
      country_code: z.string().min(2).max(3),
      state_code: z.string().min(1),
      city_code: z.string().min(1),
    }),
    postal_code: z.string().optional(),
  }),
  phones: z
    .array(
      z.strictObject({
        indicative: z
          .string()
          .regex(/^\d{1,3}$/)
          .optional(),
        number: z
          .string()
          .regex(/^\d{7,10}$/, '7 to 10 digits, no country code or spaces'),
        extension: z
          .string()
          .regex(/^\d{1,10}$/)
          .optional(),
      }),
    )
    .optional(),
  contacts: z
    .array(
      z.strictObject({
        first_name: z.string().min(1).max(100),
        last_name: z.string().max(100).optional(),
        email: z
          .string()
          .max(100)
          .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'an email address')
          .optional(),
        phone: z
          .strictObject({
            indicative: z.string().optional(),
            number: z.string().regex(/^\d{7,10}$/),
            extension: z.string().optional(),
          })
          .optional(),
      }),
    )
    .min(1)
    .max(10)
    .describe(
      'At least one contact. Its email is where Siigo sends electronic documents; Siigo ' +
        'refuses an invalid one (invalid_email).',
    ),
  comments: z.string().max(4000).optional(),
  related_users: z
    .strictObject({
      seller_id: z.number().int().positive().optional(),
      collector_id: z.number().int().positive().optional(),
    })
    .optional(),
});
export type PartyPayload = z.infer<typeof partySchema>;

// ── The registry ─────────────────────────────────────────────────────────────

export type DocumentKind =
  'invoice' | 'purchase' | 'support_document' | 'journal' | 'payment_receipt';

/** Kinds that can be listed and read. Credit notes and cash receipts are
 *  read-only here. */
export type ReadableKind = DocumentKind | 'credit_note' | 'voucher';

export interface KindInfo {
  label: string;
  path: string;
  /** Document-type code its `document.id` must have. */
  typeCode: DocumentTypeCode;
  /** Which payment-type list its payments come from (none for journals). */
  paymentsFrom?: PaymentTypeDocument;
  /** The top-level third party field. */
  party?: 'customer' | 'supplier';
  /** Siigo honours Idempotency-Key on POST: a repeat with the same key returns
   *  the document already created. Verified for invoices and journals; the
   *  payment-receipts endpoint accepts the header and ignores it. */
  idempotency: boolean;
  /** Siigo filters this list by `created_start`. The purchases and support
   *  document lists ignore every filter and return everything. */
  filtersByCreated: boolean;
}

export const KINDS: Record<ReadableKind, KindInfo> = {
  invoice: {
    label: 'sales invoice',
    path: '/v1/invoices',
    typeCode: 'FV',
    paymentsFrom: 'FV',
    party: 'customer',
    idempotency: true,
    filtersByCreated: true,
  },
  purchase: {
    label: 'purchase invoice',
    path: '/v1/purchases',
    typeCode: 'FC',
    paymentsFrom: 'FC',
    party: 'supplier',
    idempotency: false,
    filtersByCreated: false,
  },
  support_document: {
    label: 'support document',
    path: '/v1/purchase-support-documents',
    typeCode: 'DS',
    paymentsFrom: 'FC',
    party: 'supplier',
    idempotency: false,
    filtersByCreated: false,
  },
  journal: {
    label: 'accounting journal',
    path: '/v1/journals',
    typeCode: 'CC',
    idempotency: true,
    filtersByCreated: true,
  },
  payment_receipt: {
    label: 'payment receipt',
    path: '/v1/payment-receipts',
    typeCode: 'RP',
    paymentsFrom: 'FC',
    party: 'supplier',
    idempotency: false,
    filtersByCreated: true,
  },
  credit_note: {
    label: 'credit note',
    path: '/v1/credit-notes',
    typeCode: 'NC',
    party: 'customer',
    idempotency: true,
    filtersByCreated: true,
  },
  voucher: {
    label: 'cash receipt',
    path: '/v1/vouchers',
    typeCode: 'RC',
    party: 'customer',
    idempotency: true,
    filtersByCreated: true,
  },
};

export const SCHEMAS = {
  invoice: invoiceSchema,
  purchase: purchaseSchema,
  support_document: supportDocumentSchema,
  journal: journalSchema,
  payment_receipt: paymentReceiptSchema,
} as const;

export type PayloadOf<K extends DocumentKind> = z.infer<(typeof SCHEMAS)[K]>;
export type AnyPayload = PayloadOf<DocumentKind>;
