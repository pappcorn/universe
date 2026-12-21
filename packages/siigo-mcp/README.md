# siigo-mcp

Connect your agent to **Siigo Nube**, the accounting and electronic invoicing
software most Colombian companies use, through
[Siigo's official API](https://developers.siigolatam.com/docs/siigoapi/). Your
agent can look up and create third parties, and create **sales invoices,
purchase invoices, support documents, accounting journals and payment
receipts**, in your own company, with your own API credential.

It is built for companies that load many documents with someone approving them
first: every write is previewed and waits for a person's yes, duplicates are
refused, and the connector will not run if it is pointed at the wrong
environment.

```bash
/plugin marketplace add pappcorn/universe
/plugin install siigo-mcp@pappcorn-plugins
```

Setup, including how to get the credential and try everything in Siigo's
sandbox first: [docs/setup-siigo.md](../../docs/setup-siigo.md).

## What it does

| Tool                            | Writes | What it does                                                                                     |
| ------------------------------- | :----: | ------------------------------------------------------------------------------------------------ |
| `siigo_whoami`                  |   no   | Signs in and says where the connector writes: environment, API user, ledger                      |
| `siigo_catalog`                 |   no   | The account's ids: document types, taxes, payment types, cost centers, sellers, products, groups |
| `siigo_find_party`              |   no   | A third party by identification (NIT or ID, without the check digit)                             |
| `siigo_create_party`            |  yes   | A customer, supplier or other third party. Refused if it exists                                  |
| `siigo_create_invoice`          |  yes   | A sales invoice (FV). With `stamp.send` it goes to the DIAN                                      |
| `siigo_create_purchase`         |  yes   | A purchase invoice (FC) from a supplier invoice                                                  |
| `siigo_create_support_document` |  yes   | A support document (DS), for purchases from someone not required to invoice                      |
| `siigo_create_journal`          |  yes   | An accounting journal (CC). Refused unless debits equal credits                                  |
| `siigo_create_payment_receipt`  |  yes   | A payment receipt (RP): pays a purchase, an advance, or free accounting lines                    |
| `siigo_list_documents`          |   no   | Documents of one kind, newest first, with their observations                                     |
| `siigo_get_document`            |   no   | One document in full, by id or name, with its DIAN status                                        |

It does not delete, edit or annul anything. A document with legal weight is
corrected by a person, in Siigo Nube.

**Support documents: yes, the API creates them.** Siigo has its own endpoint
for them (`/v1/purchase-support-documents`), separate from purchases, and its
own document type, `DS`. Verified in Siigo's sandbox on 2026-12-21.

## How a write works

1. The assistant calls a `siigo_create_*` tool **without** `confirm_token`.
   Nothing is sent. The connector checks the document against the account and
   answers with a preview: the third party's name, the document type, each
   line with its taxes, the estimated total, the payments, what goes to the
   DIAN, the result of the duplicate check, and the exact JSON it would send.
   If something is wrong, there is no token and the preview says why.
2. The assistant shows the preview to you. You say yes, or not.
3. Only then it calls the tool again with the same arguments and the token.
   The token works once, for that exact document, for 30 minutes. Change a
   comma and it is refused.

**A batch** is the same thing many times: the assistant previews each
document, shows you the list, and confirms each token after your yes. Give each
document a `reference` (the row or file it came from): it goes into the
document's observations as `[ref …]`, and the connector refuses a second
document with the same reference.

### The environment is declared, and checked

Siigo uses the same address for its sandbox and for real companies: only the
credential says where a document lands. So you declare the environment
(`sandbox` or `production`) when you install, and:

- the connector refuses to start if it does not match the credential (Siigo's
  sandbox user is the same for everyone, `sandbox@siigoapi.com`; any other
  user is a real company);
- every write tool takes an `environment` argument, and refuses when it is not
  the configured one. The assistant has to say "production" to write there,
  and every preview says, first, which one it is.

### Duplicates

Siigo accepts the same purchase twice: same supplier, same supplier invoice
number, two purchases, double the payable. Its purchase and support document
lists ignore every filter, so they cannot be searched. The connector refuses a
duplicate three ways:

- **A local ledger** of every document it creates, written before the request
  leaves (`~/.local/state/pappcorn/siigo-mcp/ledger.jsonl`, mode 600, ids and
  keys only). It catches a second purchase or support document with the same
  supplier number (`FE-0042` and `fe-42` are the same), a second document with
  the same `reference`, and the exact same document twice.
- **A scan of Siigo**: the most recent pages of that kind of document,
  matched by supplier number or reference. The preview says how far it looked.
- **`Idempotency-Key`** on invoices and journals, derived from the document's
  content: Siigo returns the document it already made instead of a second one.

**When the outcome is unknown.** If a write times out or Siigo answers 5xx, the
document may exist. The connector does not retry. The ledger marks it unknown,
and every new preview of that document is refused until a person looks in
Siigo and settles it:

```bash
# who and where: the plugin keeps the key in your keychain, and settling does not need it
ID="--environment production --username <API user>"
npx -y -p @pappcorn/siigo-mcp pappcorn-siigo ledger $ID                  # list attempts
npx -y -p @pappcorn/siigo-mcp pappcorn-siigo ledger settle <attempt> --created <siigo-id> $ID
npx -y -p @pappcorn/siigo-mcp pappcorn-siigo ledger settle <attempt> --not-created $ID
```

Only an attempt whose outcome is unknown can be settled. None of the MCP tools
can change the ledger: settling is a step for a person at a terminal. An
assistant that also has a shell could run the CLI, so keep that command behind
your own approval.

If a document the connector created is later annulled or deleted in Siigo
Nube, its supplier number and reference stay blocked. To create it again,
release it: `pappcorn-siigo ledger release <attempt> --deleted-in-siigo $ID`.

### What is checked before anything is sent

Siigo blocks an API user temporarily when more than 80% of its requests in
seven days are errors, so the preview catches what it can first: the document
type exists, is active and is the right kind; the third party exists; every
tax, payment type and cost center exists and is active; a credit payment has a
due date; a cost center is there when the document type requires one; values
have at most two decimals; a journal balances; payments match the estimated
total (a warning, since the estimate only knows IVA, Impoconsumo and
Retefuente). The client also paces itself under Siigo's limit (100 requests a
minute, 10 in the sandbox) and waits on a 429.

## What we learned about Siigo's API

Verified against Siigo's sandbox, December 2026, plus what Siigo's docs say.
Each of these cost someone a failed run before.

- **`Partner-Id: siigoapi`, always.** The header is mandatory, and outside
  Siigo's partner marketplace `siigoapi` is the only value that works. Your
  app's name gets `400 invalid_partner_id` on every request.
- **The token lasts 24 hours.** `POST /auth` with `username` and `access_key`.
  Changing the email of Siigo Nube's administrator, or generating a new key,
  invalidates the old one.
- **Ids are per company.** Document types, taxes, payment types, sellers, cost
  centers: read them from the account (`siigo_catalog`). The sandbox's are
  not production's.
- **The sandbox is one company shared by every integrator.** Others see and
  change what you put there, and most of its document types belong to them.
  Put nothing real in it.
- **Third parties are searched by `identification`, without the check digit,**
  and only exact matches count. Siigo computes the NIT check digit itself.
  Creating one that exists answers `already_exists`.
- **Declare every tax, IVA 0% included.** A product configured with IVA 0% in
  Siigo Nube still comes back with no taxes; a line without one is a different
  tax document.
- **On purchases, Siigo adds IVA and subtracts Retefuente** from each line:
  10,000 + IVA 19% − Retefuente 2.5% totals 11,650. Payments must add up to
  that total (`invalid_total_payments`).
- **A credit purchase leaves a payable keyed by the supplier's invoice
  number,** not by the FC name Siigo gives the purchase. To pay it, a payment
  receipt's `items[].due` is `{prefix, consecutive}` from `provider_invoice`,
  installment 1. Using the FC answers `invalid_reference: The due doesn't
exist`.
- **Credit or cash is the payment type.** In the FC list, types of kind
  `Proveedor` with a due date leave a payable; `CarteraProveedor` ones pay on
  the spot.
- **`Idempotency-Key`**: letters and digits only, at most 30 characters.
  Honoured by invoices and journals (the same key returns the same document);
  accepted and ignored by payment receipts. Siigo does not say how long it
  remembers a key.
- **Siigo does not refuse duplicate purchases.** Only an identical request
  within seconds gets `409 duplicated_document`.
- **List filters differ by endpoint.** Invoices, journals and payment receipts
  filter by `created_start`; purchases and support documents ignore every
  filter and do not sort strictly by date.
- **Two error shapes.** `{"Status","Errors":[{"Code","Message","Params"}]}`
  from most endpoints, the same in lower case from payment receipts.
- **No chart-of-accounts endpoint.** Account codes are checked when the
  document is created (`invalid_account`).
- **Electronic documents in the sandbox never reach `Accepted`.** The test
  DIAN leaves them pending or rejected; issuing works, acceptance can only be
  seen in production.
- **Volume:** 100 requests a minute per company (10 in the sandbox); more than
  80% errors over seven days blocks the API user for a while.

## Configuration

| Variable                         | What                                                                                                                                     |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `SIIGO_ENVIRONMENT`              | `sandbox` or `production`. Required (here or in the credential file). No default                                                         |
| `SIIGO_USERNAME`                 | The API user                                                                                                                             |
| `SIIGO_ACCESS_KEY`               | The access key. Never printed                                                                                                            |
| `SIIGO_MCP_CREDENTIALS`          | Instead of the two above: a JSON file `{"username","access_key","environment"}`. Default `~/.config/pappcorn/siigo-mcp/credentials.json` |
| `SIIGO_MCP_STATE_DIR`            | Where the ledger lives. Default `~/.local/state/pappcorn/siigo-mcp`                                                                      |
| `SIIGO_MCP_RATE_PER_MINUTE`      | Requests a minute, at most Siigo's limit for the environment                                                                             |
| `SIIGO_MCP_DUPLICATE_SCAN_PAGES` | Pages of 100 scanned in Siigo for a duplicate. Default 3, 0 turns the scan off                                                           |

The connector talks to one host, `https://api.siigo.com`.

## CLI

Read-only, plus the ledger:

```bash
npm run siigo -w @pappcorn/siigo-mcp -- whoami
npm run siigo -w @pappcorn/siigo-mcp -- party 900123456
npm run siigo -w @pappcorn/siigo-mcp -- list purchase
npm run siigo -w @pappcorn/siigo-mcp -- preview purchase --file purchase.json --reference row-12
```

`preview` runs every check a write tool runs and sends nothing.

## License

MIT.
