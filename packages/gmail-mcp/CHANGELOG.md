# Changelog

All notable changes to `@pappcorn/gmail-mcp`. This project follows
[semantic versioning](https://semver.org/).

## 0.4.2

### Changed

- Updated dependencies (#132). The bundled server was rebuilt with them.

## 0.4.1

### Security

- **Dependencies updated to their patched releases.** The bundled server now
  carries zod 4.6.7, fast-uri 3.1.9 and MCP SDK 1.32.2. The tools are
  unchanged.

## 0.4.0

### Changed

- **Plain-text mail now reads properly on delivery.** A text-only message stays one line per paragraph in the sender's Sent copy, but the delivered copy's plain part is cut at about 70-75 columns, so recipients saw sentences broken mid-line. `mail_send` and `mail_draft` now always send `multipart/alternative`: your text unchanged as `text/plain`, plus a generated `text/html` that fills the width of the screen. Blocks separated by a blank line become paragraphs, single newlines become line breaks, the text is HTML-escaped, and `http(s)` URLs become links that leave a sentence's closing punctuation out. Nesting inside `multipart/mixed` with attachments is unchanged.
- **Behavior change: a plain-text body that looks hard-wrapped by hand is refused.** That means three or more consecutive lines of 55-80 characters that stop mid-sentence with more text following; list items, quoted lines and code-looking lines don't count. The error asks for one line per paragraph. Pass `allow_hard_wraps: true` (CLI: `--allow-hard-wraps`) if the line breaks are intentional.

### Fixed

- **Paragraphs keep their blank line when text is derived from HTML.** `</p>` used to yield a single newline, so the `text/plain` part of an `html: true` message, and the text of HTML mail read through `mail_read_thread`, ran its paragraphs together.
- **Text derived from HTML is decoded once and fully stripped.** `&amp;lt;` used to read as `<` instead of `&lt;`, and a tag split so that removing it formed a new one could survive the single pass. The passes are capped at 8, so a deeply nested message can't stall the server. Past the cap, every angle bracket is removed.

## 0.3.3

### Changed

- **The plugin bundle is rebuilt from the current lockfile.** `server/mcp.cjs`,
  the file a plugin install runs, had not been rebuilt since #33. It now ships
  the dependency versions npm users already get (zod 4, MCP SDK 1.32). The tool
  surface is unchanged. See #84.

## 0.3.2

### Fixed

- **`pappcorn-gmail-setup` now runs when installed.** Invoked through npx (or
  any install), it exited 0 without printing anything: the script's
  "am I the program?" check compared the `node_modules/.bin/` symlink path
  with the resolved file path, never matched, and skipped setup entirely.
  Running `node scripts/mint-token.mjs` from a clone was unaffected. The check
  now compares real paths, with a regression test that runs the script through
  a symlink.

## 0.3.1

### Changed

- **The bundled server moved from `bin/mcp.cjs` to `server/mcp.cjs`.**
  claude.ai's hosted-plugin validation rejects plugins that ship a top-level
  `bin/` directory (CLI installs add it to `PATH`, but the admin approval
  surface does not show it), so the marketplace could not be added from
  claude.ai. The plugin's `.mcp.json` already launches the server explicitly
  via `mcpServers`, which is the sanctioned mechanism — only the path changed.
  If you point an MCP client at the bundle by absolute path (a clone, or the
  npm tarball), update it to `server/mcp.cjs`. The npm `bin` entry points
  (`gmail-mcp`, `pappcorn-gmail-mcp`, `pappcorn-gmail`, `pappcorn-gmail-setup`)
  are untouched.

## 0.3.0

One machine can now serve more than one mailbox safely.

### Added

- **Working-directory-scoped configuration.** The connector looks for a `.env`
  starting at the process working directory and walking up to the repository
  root. That is how a folder says "this project uses that mailbox". The walk
  stops at the directory containing `.git`, never enters your home directory,
  and never resolves from the package's install location. If no `.env` is in
  scope, nothing is borrowed from elsewhere.
- **A documented precedence order**, highest first: process environment (what
  the Claude plugin supplies from your keychain) → the nearest `.env` →
  `$GMAIL_MCP_CREDENTIALS` → `~/.config/pappcorn-gmail-mcp/credentials.json`.
  `.env` fills in variables the environment does not set; it never overrides
  them.
- **`GMAIL_ACCOUNT` is now an assertion that fails closed.** When it is set, the
  first Gmail call verifies it against the mailbox the credential actually
  opens — the live profile, not the `account` field written inside the
  credential file. A mismatch denies access instead of acting on the wrong
  mailbox.
- **`whoami` reports where the credential came from** (`credential:` line, also
  in `mail_whoami` and in `--json`). Paths and origins only, never a credential
  field.
- **`mint-token --force`**, plus a confirmation prompt when the destination is
  not provably the same mailbox.
- Tests for the resolution and destination rules (`npm test`, Node's built-in
  runner, no new dependencies).

### Fixed

- **`mint-token` no longer destroys an existing credential.** It refuses to
  overwrite a file — or a **symlink**, which it previously followed silently —
  that holds a different or unreadable mailbox, reporting what is there and
  requiring a confirmation or `--force`.
- **Two mailboxes can no longer be served each other's access token.** The token
  cache is keyed by a non-reversible digest of the credential in use instead of
  by an optional account label, so credentials that declare no account no longer
  share one cache slot. Each identity also gets its own cache file, so
  alternating between mailboxes stops thrashing the cache.

### Changed

- **`mint-token` picks a safer default destination.** With no `--out`: the
  global default path for your first mailbox and when re-minting that same
  mailbox; `~/.config/pappcorn-gmail-mcp/<mailbox>.json` for any other one. It
  then prints the `.env` lines that point a project at it, including the
  reminder to add `.env` to `.gitignore`.
- A credential minted before this version carries no `account` field, so
  `mint-token` cannot tell which mailbox it holds and leaves it alone rather
  than refreshing it in place. It now says exactly that — and how to check what
  that older file is — instead of implying you had a second mailbox.
- The global credential path still works exactly as before — every existing
  install keeps running untouched — but it is no longer the recommended way to
  configure more than one mailbox.

## 0.2.0

- Visual setup walkthrough (`docs/how-to-gmail.md`) and clone-free `npx` setup.

## 0.1.0

- First release: `mail_whoami`, `mail_search`, `mail_read_thread`, `mail_send`,
  `mail_draft`, `mail_label`, `mail_archive`, plus the matching CLI.
