# Changelog

All notable changes to `@pappcorn/x-mcp`. This project follows
[semantic versioning](https://semver.org/).

## 0.1.2

### Changed

- Updated dependencies (#132). The bundled server was rebuilt with them.

## 0.1.1

### Security

- **Dependencies updated to their patched releases.** The bundled server now
  carries zod 4.6.7, fast-uri 3.1.9 and MCP SDK 1.32.2. The tools are
  unchanged.

## 0.1.0

### Added

- **Publish a post on X as your own account** (`x_post`), through X's API v2.
  Two-phase: the first call returns a preview and a single-use confirm token,
  bound to the exact text and the account; only a second call with the same
  text and the token publishes. A bad token is refused before any call to X.
- **The preview counts the way X does, and shows the price.** X has no way to
  validate a post without publishing and billing it, so the connector computes
  X's weighted length locally (NFC, 280, any link 23, an emoji 2, CJK 2), lists
  every link X will make (a bare domain counts), and shows what X's pricing page
  says the post costs: US$0.20 with a link, US$0.015 without (read 2026-12-11).
- **Account guard.** The connector refuses to preview or post when its
  credential belongs to an account other than the one the setup recorded, or
  the one `X_USERNAME` names.
- **Read the account's own posts** (`x_list_posts`), without replies or
  reposts, with public metrics.
- **`x_whoami`**: which account, where the credential came from, whether it
  renews on its own. The account is looked up once per server run, since X
  bills the lookup.
- **OAuth 2.0 with PKCE, renewed on its own.** X disabled OAuth 1.0a for new
  apps and retires it on 2027-03-31. The connector treats every refresh as
  rotating: the refresh token X returns is written to disk before the new
  access token is used, and a lock file makes renewals in the MCP server and
  the CLI take turns.
- **Setup script** (`pappcorn-x-setup`): authorizes your own app on loopback,
  refuses any account other than `--username` and writes nothing then, takes
  the client secret only from a file or the environment, and prints no secret.
- **Read-only CLI** (`pappcorn-x`): `whoami`, `posts`, and `count`, which
  measures a draft locally for free.
- A local, append-only record of every post published, in
  `~/.local/state/pappcorn/x-mcp/actions.jsonl`.
