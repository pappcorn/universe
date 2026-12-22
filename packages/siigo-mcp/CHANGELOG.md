# Changelog

All notable changes to `@pappcorn/siigo-mcp`. This project follows
[semantic versioning](https://semver.org/).

## 0.1.1

### Changed

- Updated dependencies (#132). The bundled server was rebuilt with them.

## 0.1.0

### Added

- **Siigo Nube through its official API.** Look up third parties and the
  account's catalogs (document types, taxes, payment types, cost centers,
  sellers, products, account groups), list and read documents, and create
  third parties, sales invoices, purchase invoices, support documents,
  accounting journals and payment receipts.
- **Every write is two-phase.** The first call checks the document against the
  account and returns a preview plus a single-use token bound to that exact
  document, account and environment; only a second call with the token writes.
- **The environment is declared and checked.** `sandbox` or `production`, no
  default. The server refuses to run when it does not match the credential,
  and every write names the environment it means.
- **Duplicates are refused**: a local ledger of every document created, a scan
  of Siigo's recent documents, `Idempotency-Key` where Siigo honours it, and an
  optional `reference` per document. A write whose outcome is unknown blocks
  that document until a person settles it with the CLI.
