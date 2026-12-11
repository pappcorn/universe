# Connect your X account

This guide gets your assistant **publishing posts on X as your own account**,
through X's official API. You create your own X app and pay X directly for
what it publishes. Nothing is shared with PappCorn or anyone else.

> **Read this before you start. X bills every post.** X has no free tier for
> new developers any more. Since February 2026 the API is **pay-per-use**: you
> buy credits in X's developer console, and each request spends some. A post
> with a link costs much more than one without. The prices are below. Budget
> **about 15 minutes** and a payment card.

## What it costs, and what it allows

X's [pricing page](https://docs.x.com/x-api/getting-started/pricing), as read on
2026-12-11. X says current rates always live in its developer console, so check
there before you rely on these.

| What the connector does                         | X's price           |
| ----------------------------------------------- | ------------------- |
| Publish a post **with a link** (any number)     | US$0.20             |
| Publish a post without a link                   | US$0.015            |
| Read the account's own posts (`x_list_posts`)   | US$0.001 per post\* |
| Check which account it is (`x_whoami`, preview) | US$0.01, once a run |

\* When the app belongs to the same account it reads. Otherwise X bills it as
an ordinary read, US$0.005 per post.

A bare domain such as `pappcorn.com` counts as a link: X turns it into one. The
preview lists every link it found and the price, before you confirm. X bills
only requests that succeed, so a post X refuses costs nothing.

For scale: 2 to 10 posts with a link a week comes to about **US$2 to US$9 a
month**.

**Limits** ([rate limits](https://docs.x.com/x-api/fundamentals/rate-limits)):
100 posts per 15 minutes per account, 10,000 per day per app. No monthly cap on
posts. X refuses a post identical to a recent one from the same account.

**What the API no longer allows.** Since 2026-02-23, the API can only reply to a
post when its author mentioned you or quoted you first. Quote posts need X's
Enterprise plan. This connector publishes posts and reads them. It does not
reply, quote, delete or edit.

## Why OAuth 2.0

X turned off OAuth 1.0a, the old "API key and access token" pair, for apps
created after its new console launched, and
[retires it](https://docs.x.com/fundamentals/authentication/oauth-1-0a/api-key-and-secret)
for every app on 2027-03-31. This connector uses **OAuth 2.0 with PKCE**:
the account approves your app once in a browser, and the connector renews its
access on its own. An access token lasts two hours. X replaces the refresh
token each time it is used, and the connector keeps the newest one on your
machine.

---

## Before you start

- The X account that will post, and its password. Here we use **@thepappcorn**
  as the example.
- A payment card for X's credits.
- Node.js 20 or newer (`node --version`).

---

## Step 1 — Create the app in X's developer console

1. Log in to X **as the account that will post**, then open
   [console.x.com](https://console.x.com). Creating the app from that same
   account makes its own-post reads the cheapest kind, and keeps everything
   about the brand under the brand's account.
2. Accept the Developer Agreement. Describe the use case in plain words, for
   example: "Publish our own blog articles from our company account. Every post
   is written and approved by a person before it goes out. No replies, no
   mentions, no reading other accounts."
3. Create a **new app**. Name it after your company or product.
4. X shows the app's keys **once**. You need the **OAuth 2.0 Client ID and
   Client Secret**, not the "API Key and Secret" (those are the OAuth 1.0a
   pair, which this connector does not use). Save the Client Secret in a file
   that only you can read, for example:

   ```bash
   mkdir -p ~/.config/pappcorn/x-mcp
   ( umask 077; pbpaste > ~/.config/pappcorn/x-mcp/client-secret.txt )
   ```

   Or keep it in your password manager and write the file from there when you
   run the setup. Never paste it into a chat or a command line.

## Step 2 — Set up user authentication

In the app's **User authentication settings**:

| Setting         | Value                                                     |
| --------------- | --------------------------------------------------------- |
| App permissions | **Read and write**                                        |
| Type of app     | **Web App, Automated App or Bot** (a confidential client) |
| Callback URI    | `http://127.0.0.1:8920/callback`, exactly                 |
| Website URL     | your company's website, e.g. `https://pappcorn.com`       |

The callback must match character for character: `127.0.0.1`, not
`localhost`, port `8920`, path `/callback`. To use another port, register that
one and pass `--port` to the setup.

> X has moved these screens before. If a label here does not match the
> console, look for the same idea: write permission, a confidential app type,
> and the callback address.

## Step 3 — Load credits

In the console's billing section:

1. Add the card and buy a first batch of credits. **US$10 lasts weeks** at the
   pace above. X's console has offered US$20 of free credits after the first
   purchase (its changelog, 2026-10-02).
2. Set a **spending limit** and a **budget alert**. Leave auto-recharge off
   until you know your monthly spend.

Without credits, every request fails, the setup's account check included.

## Step 4 — Authorize the app as the account

From any terminal:

```bash
npx -y -p @pappcorn/x-mcp pappcorn-x-setup \
  --client-id <OAuth 2.0 Client ID> \
  --client-secret-file ~/.config/pappcorn/x-mcp/client-secret.txt \
  --username thepappcorn
```

1. The script prints a link. Open it **in a browser on the same machine**,
   logged in to X as @thepappcorn. If the browser is logged in to another
   account, switch accounts in X first, or use a private window.
2. Check the account on the consent screen and approve.
3. X sends the browser back to `127.0.0.1:8920`, and the script catches it. X's
   authorization code lasts 30 seconds, so do this on the machine that runs the
   script, not on a phone.

The script asks X which account approved. **If it is not @thepappcorn, it
writes nothing** and tells you how to remove the access you just gave. If it
is, it writes `~/.config/pappcorn/x-mcp/credentials.json` (chmod 600) and
prints no token or secret.

That file holds the Client Secret next to the tokens, because renewing the
access token needs both. Treat it like a password: whoever copies it can post
as the account until you revoke the app's access and regenerate the Client
Secret (see [Revoking](#revoking)). Don't sync it to a cloud drive or commit it.

From then on the connector refuses to post if its credential ever belongs to
another account.

## Step 5 — Label the account as automated

X's [developer guidelines](https://docs.x.com/developer-guidelines) ask
accounts that post through the API to turn on the **Automated** label and link
it to the person who manages it. On X, as @thepappcorn, look for **Automation**
in the account's settings and choose the managing account. This guide could not
confirm where X puts that setting today, and X has been rolling the label out by
groups: if you do not see it, check again later.

A person still writes and approves every post. The label tells readers that
software sends it.

## Step 6 — Check it

```bash
npx -y -p @pappcorn/x-mcp pappcorn-x whoami
npx -y -p @pappcorn/x-mcp pappcorn-x count "Tu borrador con https://pappcorn.com/blog/algo"
```

`whoami` names the account (X bills about US$0.01). `count` is free: it shows
X's weighted length, the links it found and the price, without calling X.

Then install the plugin (`/plugin install x-mcp@pappcorn-plugins`), leave every
field empty so it uses the credential file, start a new session, and ask for
`x_whoami`. Ask for a post and **do not confirm it**: read the preview. Only
confirm a post you are willing to leave up and pay for. The connector cannot
delete it. You delete a post in X itself.

---

## How a post goes out

Every post takes two calls, and nothing goes out on the first one:

1. `x_post` with the text returns a **preview**: the account, X's weighted
   length out of 280, every link found, the price, and the exact text. It
   publishes nothing and bills nothing.
2. The person reads it and says yes. Only then the assistant calls `x_post`
   again with the **same text** and the `confirm_token` from the preview. Any
   change to the text, even a comma, voids the token. Tokens are single-use,
   last 15 minutes, and do not survive a restart.

Each publish is recorded locally in `~/.local/state/pappcorn/x-mcp/actions.jsonl`:
when, which account, the link, the text and the price.

## Troubleshooting

| What you see                              | What it means                                                                                                            |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `token exchange failed (HTTP 400)`        | The callback registered on the app is not exactly `http://127.0.0.1:8920/callback`, the secret is wrong, or 30 s passed. |
| `the account that approved is @…, not @…` | The browser was logged in to another account. Nothing was written. Log in as the right one and run the setup again.      |
| `out of credits` / HTTP 402               | Buy credits in console.x.com.                                                                                            |
| HTTP 403 when posting                     | The app is not set to Read and write, or the setup ran before you changed that. Fix it and run the setup again.          |
| `duplicate content`                       | X refuses a post identical to a recent one. Change the text.                                                             |
| `X refused to renew the access token`     | The refresh token was revoked, or its chain was lost (the cache folder was deleted). Run the setup again.                |

## Revoking

On X, as the account: Settings → Security and account access → Apps and
sessions → Connected apps → your app → revoke. You can also regenerate the
Client Secret in console.x.com. Deleting `~/.config/pappcorn/x-mcp/` and
`~/.cache/pappcorn/x-mcp/` only stops that machine.
