# Changelog

All notable changes to `@pappcorn/gsheets-mcp`. This project follows
[semantic versioning](https://semver.org/).

## 0.3.1

### Changed

- Updated dependencies (#132). The bundled server was rebuilt with them.

## 0.3.0

### Added

- **`drive_upload`** — upload local files (a ZIP, images, an Excel…) into a
  Drive folder and get back their links. Two-phase like the sheet writes: a call
  without `confirm_token` previews the destination and the files and writes
  nothing; the token is bound to each file's path, size and modification time
  and to what the destination already holds under those names, so a changed file
  or a repeated upload invalidates it. Optional `subfolder`
  (reused if it already exists, created otherwise). Uses Drive's resumable
  upload, so files up to 100 MB work. Refuses relative paths, anything under a
  hidden path (`.ssh`, `.config`, `.env`…), the connector's own credential files
  wherever they live, key/credential file names, more than
  20 files, files over 100 MB and batches over 200 MB. Each uploaded file is
  appended to the same audit log as the sheet writes. No new scopes: it uses
  `drive.file`.

## 0.2.2

### Security

- **Dependencies updated to their patched releases.** The bundled server now
  carries zod 4.6.7, fast-uri 3.1.9 and MCP SDK 1.32.2. The tools are
  unchanged.

## 0.2.1

The tools behave exactly as in 0.2.0. Versions 0.1.3 and 0.2.0 shipped only as
the Claude Code plugin, so coming from npm 0.1.2 this version also brings
everything listed under them.

### Fixed

- The server reports its real version to MCP clients. It had always said 0.1.0.

### Added

- This changelog, also included in the npm package.

## 0.2.0

Plugin only, not published to npm.

### Added

- **A service account can be the credential**, as an alternative to your own
  Google OAuth app. Point `GSHEETS_SERVICE_ACCOUNT_KEY` (or the plugin's
  _Service-account key file_ field) at the key file. The connector then reaches
  only what was shared with the service account's email, and edits are attributed
  to it. A key in the connector's own credentials file is recognized too, and
  `GOOGLE_APPLICATION_CREDENTIALS` is used only when nothing else is configured.
  Domain-wide delegation is not supported, on purpose.
- `sheet_whoami` says which type of credential is in use.

### Changed

- Configuring both a service-account key and OAuth variables is refused instead
  of guessing which one you meant. Existing OAuth setups work as before.
- When `sheet_import_xlsx` fails because a service account has no Drive storage
  of its own, the error says so and how to fix it: import into a shared drive.

## 0.1.3

Plugin only, not published to npm.

### Fixed

- `sheet_locate` finds spreadsheets that live in shared drives.
