# x-mcp

An MCP server that **publishes posts on X as your own account**, through X's
official API v2, and reads the account's recent posts. Every post is previewed
first, with X's own length count, the links X will make, and the price X
charges for it, and goes out only after a person confirms.

Bring your own X app: you pay X directly, with pay-per-use credits, and your
credential never leaves your machine.

## Tools

| Tool           | What it does                                                                                       | Outward? |
| -------------- | -------------------------------------------------------------------------------------------------- | -------- |
| `x_whoami`     | The account the credential posts as, where the credential came from, and whether it renews itself. | no       |
| `x_list_posts` | The account's recent posts, without replies or reposts, with public metrics and links.             | no       |
| `x_post`       | Publish a text post (links allowed). Two-phase: preview, then confirm with a single-use token.     | **yes**  |

There is no delete, edit, reply or quote. Since 2026-02-23 X lets the API reply
only where it was summoned, and quoting needs an Enterprise plan. A published
post is removed by a person, in X.

## What the preview shows

```
PREVIEW — post on X

As:        @thepappcorn (PappCorn)
Audience:  public
Length:    71 of 280 (X's count: a link is 23, an emoji 2)
Links:     https://pappcorn.com/blog/memoria
           X shows a card from the linked page's own preview tags.
Price:     US$0.20 (X's rate for a post with a link; US$0.015 without), billed only if it publishes.

──── text ────
Escribimos cómo le damos memoria a un agente 🧠 https://pappcorn.com/blog/memoria
──────────────
```

X has no way to check a post without publishing and billing it, so the count is
computed locally with X's documented rules: NFC first, 280 weighted characters,
any link 23, an emoji 2, CJK 2. X stays the final judge, and a post it refuses
is not billed.

## The confirmation gate

- A call without `confirm_token` publishes nothing and bills nothing.
- The token is random, single-use, lasts 15 minutes, lives only in memory, and
  is bound to the exact text and the account. Change a comma and it is void.
- A bad token is refused before any call to X.
- The connector refuses to preview or post when the credential belongs to an
  account other than the one it was set up for.

## Setup

[docs/setup-x.md](../../docs/setup-x.md): create the app in console.x.com, set
it to Read and write with the callback `http://127.0.0.1:8920/callback`, load
credits, then:

```bash
npx -y -p @pappcorn/x-mcp pappcorn-x-setup \
  --client-id <OAuth 2.0 Client ID> \
  --client-secret-file <file holding only the Client Secret> \
  --username <handle>
```

## CLI (read-only)

```bash
npx -y -p @pappcorn/x-mcp pappcorn-x whoami
npx -y -p @pappcorn/x-mcp pappcorn-x posts --count 5
npx -y -p @pappcorn/x-mcp pappcorn-x count --file draft.txt   # free, no call to X
```

Publishing is MCP-only, behind the gate.

## Local files

| Path                             | What                                                       |
| -------------------------------- | ---------------------------------------------------------- |
| `~/.config/pappcorn/x-mcp/`      | The credential the setup wrote (chmod 600)                 |
| `~/.cache/pappcorn/x-mcp/`       | Renewed tokens. X replaces the refresh token on every use. |
| `~/.local/state/pappcorn/x-mcp/` | `actions.jsonl`, the local record of every post published  |

Environment variables: [docs/install.md](../../docs/install.md).

## License

MIT
