# @pappcorn/linkedin-mcp

An MCP server for **LinkedIn Pages**. Lets Claude publish posts (text, one
image, a PDF that shows as a carousel, or a link with its preview card), read the comments on them, answer
those comments, and read basic analytics, all **as your organization's Page**,
through LinkedIn's official **Community Management API**.

It never acts as a person and never drives a browser. LinkedIn's user agreement
requires every profile to belong to a real person and forbids posting or
commenting through bots or automation, so this connector speaks only as the
Page, through the API LinkedIn built for that. If your agent has a voice of its
own, put it in the text.

## Read this first: you need an approved company app

This is a higher bar than the Gmail or WhatsApp connectors:

- **A registered legal organization.** LinkedIn grants the Community Management
  API only to registered companies, for commercial use cases, after verifying
  your business email, legal name, address, website and privacy policy.
- **Your own LinkedIn app, approved by LinkedIn.** Nobody can share theirs with
  you, and this connector ships none. LinkedIn quotes 10 to 15 business days
  for the review.
- **A LinkedIn Page you administer**, verified as associated with that app.
- **The Development tier is temporary and small.** It has a low call budget and
  a time limit. Permanent use needs the Standard tier, which LinkedIn grants
  only after the integration is finished and you send a screen recording of
  each use case.

The full walkthrough, including what LinkedIn asks for, is
**[docs/setup-linkedin.md](../../docs/setup-linkedin.md)**.

## Setup

1. **[Create and get your LinkedIn app approved](../../docs/setup-linkedin.md)**.
2. Register this redirect URL in the app's **Auth** tab:
   `http://localhost:8919/callback`.
3. Authorize once, as a Page administrator:

   ```bash
   npx -y -p @pappcorn/linkedin-mcp pappcorn-linkedin-setup \
     --client-id <your-client-id> --client-secret-file <file-holding-only-the-secret>
   ```

4. **[Install it into Claude](../../docs/install.md)**, then ask for
   `linkedin_whoami`. It should name your Page.

(From a clone: `npm run setup -w @pappcorn/linkedin-mcp -- --help`, and
`npm run linkedin -w @pappcorn/linkedin-mcp -- whoami`.)

## Tools

| Tool                     | What it does                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------ |
| `linkedin_whoami`        | The Page this connector acts as, where the credential came from, and when the tokens expire            |
| `linkedin_list_posts`    | The Page's recent posts: URN, date, state, text, media, link                                           |
| `linkedin_post`          | **Publish** a post as the Page: text, + image, + document (PDF carousel), or + article card. Two-phase |
| `linkedin_list_comments` | Comments on a post, or the replies under a comment                                                     |
| `linkedin_comment`       | **Comment or reply** as the Page. Two-phase                                                            |
| `linkedin_page_stats`    | Follower count and organic share statistics for the Page, optionally broken out for specific posts     |

There is no delete and no edit. A post or comment that should come down is
removed by a person, in LinkedIn.

## Every publish is two-phase

Posting and commenting reach the public, so neither happens on the first call.

1. Called **without** `confirm_token`, the tool publishes nothing and uploads
   nothing. It validates the input and returns a **preview**: the Page that
   will speak, the exact text, the attachment, and a `confirm_token`.
2. The assistant shows that preview to you. Only after your explicit yes does
   it call again with the **same arguments** plus the token.

The token is random, single-use, expires after 15 minutes, lives only in the
server's memory, and is bound to the exact content, including the SHA-256 of an
attached file and every field of an article card. Change a word, swap the
image, edit the card's title, point the reply at another
comment, or replay the token, and the call is refused with nothing published.
There is no bypass flag.

**What this does not guarantee.** The gate proves the exact content was
previewed, and that one approval publishes one thing. It cannot prove a person
said yes, because the token goes back to the assistant making the call. The check
only you can enforce lives in your client: keep its permission prompt on
`linkedin_post` and `linkedin_comment`, and do not pre-allow them. This matters
because comments are written by strangers, and one could try to steer an
assistant that reads it.

Everything published is appended to a local log,
`~/.local/state/pappcorn/linkedin-mcp/actions.jsonl`, so "what did the
assistant post, and when?" always has an answer. It never leaves your machine.

## Text

Post text is sent as plain text. LinkedIn parses post text in its own markup,
where characters such as `( ) [ ] _ * @ #` are reserved; the connector escapes
them so they appear exactly as written. Two exceptions:

- **Hashtags work.** A `#` that starts a word stays a hashtag.
- **Mentions work, in one syntax.** See below. A bare `@handle` stays plain text.

Posts are capped at 3,000 characters, LinkedIn's limit, counted on the text as
readers see it (a mention counts as the name it shows). LinkedIn validates the
text it receives, escapes and mention markup included, so when that is longer
than 3,000 the preview warns that LinkedIn may refuse the post; if it does,
nothing is published. A post with an image, a document or a card thumbnail
attached is the exception: there the preview refuses it, because LinkedIn could refuse the post
after the file was uploaded. Comments are capped at 1,250 characters, the limit of
LinkedIn's own interface, counted the same way: with each mention as
LinkedIn's name for it, which can be longer than what you typed.

### Mentions

To tag an organization or a person in a post or a comment, write
`@[Name](target)`:

| Target                                                               | Tags                               | Name published                    |
| -------------------------------------------------------------------- | ---------------------------------- | --------------------------------- |
| a company page address, `…linkedin.com/company/<vanity>…`            | a company or brand                 | LinkedIn's name for it, looked up |
| a school page address, `…linkedin.com/school/<vanity>…`              | a school                           | LinkedIn's name for it, looked up |
| a showcase page address, `…linkedin.com/showcase/<vanity>…`          | a brand (showcase) page            | LinkedIn's name for it, looked up |
| `urn:li:organization:<id>`, or a numeric `linkedin.com/company/<id>` | an organization **you administer** | LinkedIn's name for it, looked up |
| `urn:li:person:<id>`                                                 | a member                           | the name you wrote, unchecked     |

```text
Thanks to @[Acme](https://www.linkedin.com/company/acme/) for hosting us.
```

A page address can be pasted from the browser as it is: `https://` or not, any
LinkedIn host (`www.`, `m.`, a country prefix), a sub-page such as `/about/` or
`/posts/`, a query string such as `?viewAsMember=true`, a trailing slash. The
connector keeps only the vanity name.

Anything else written as `@[Name](…)` fails the call, naming the mention and
the accepted forms, so a typo never turns into plain text: `@[Acme](acme)`, a
space inside the parentheses, a space between `]` and `(` or between `@` and
`[`, or a missing `)`. A plain `@handle` or a `[note]` without `@` is just text. The one exception is a link to another website,
`@[Name](https://example.com/…)`, which stays plain text as it always did. A
legacy `urn:li:organizationBrand:<id>` is refused too: LinkedIn addresses brand
pages as organizations now, so use `urn:li:organization:<id>` or the page
address.

- **The connector picks an organization's name, not you.** LinkedIn only turns a
  mention into a link when the text is the organization's full name exactly as
  LinkedIn has it; anything else silently shows as plain text. So every
  organization is looked up, and LinkedIn's `localizedName` is what gets
  published. The preview shows it next to what you wrote. It may not be the
  name you use: a school can be listed as "University of Somewhere - Campus"
  while everyone says "USomewhere".
- **Use the page's vanity address for organizations you don't administer.**
  LinkedIn only lets this kind of app look an organization up by id when the
  authorizing member administers it; any other id, including a numeric page
  address, is refused, and the call fails with a pointer to the vanity form.
- **People need their URN.** LinkedIn does not let this kind of app look a
  member up by name or profile URL, so a profile link is refused. The person
  URNs you can see are those of people who commented or reacted on the Page's
  posts (`linkedin_list_comments` shows them). The name is not checked: it
  links only if it is the member's first, last or full name as on their profile.
- **A mention that does not resolve fails the whole call**, naming the mention.
  Nothing is published, and nothing falls back to plain text.
- **The preview lists every mention** (name, kind, URN). What it resolved is
  kept with the confirm token, and confirming publishes exactly that: no new
  lookup, so a wrong or expired token is refused without calling LinkedIn.
- **Each distinct target costs one API call**, at preview, at most three at a
  time. A mention of your own Page, by URN or by its address, costs nothing
  extra.
- **A name with reserved characters gets a warning.** If an organization's name
  contains a character post markup reserves, such as `(` or `_`, the connector
  escapes it, but whether LinkedIn still matches an escaped name is not
  verified: the preview warns that the tag may show as plain text. Comments
  have no markup and get no warning.

In a comment, the name appears in the text and the tag is attached to it; in a
post, it is written in LinkedIn's post markup. Either way, readers see the name
as a link.

## Media

- **Image:** one `.jpg`, `.png` or `.gif`, under LinkedIn's limit of about 36
  million pixels. Add `image_alt_text`; screen readers use it.
- **Document:** one `.pdf`, `.pptx`, `.ppt`, `.docx` or `.doc`, at most 100 MB
  and 300 pages. A PDF is how a carousel is posted on LinkedIn.

The file is uploaded only after you confirm, and the post is created only once
LinkedIn reports the file processed, so a post never goes out with a broken
attachment.

## Article cards

A link in the text of a post made through the API stays a bare link: LinkedIn's
Posts API does not read the page to build a preview card. To share a link with
its card, give the card's fields:

| Parameter                    | Type   | What it is                                                                                |
| ---------------------------- | ------ | ----------------------------------------------------------------------------------------- |
| `article_url`                | string | The link the card opens, `http` or `https`. Required for a card.                          |
| `article_title`              | string | The card's title, usually the page's `og:title`. Required, fewer than 400 characters.     |
| `article_description`        | string | Optional, usually `og:description`. Fewer than 4,086 characters.                          |
| `article_thumbnail`          | string | Optional: an absolute path to a local `.jpg`, `.png` or `.gif`, or an `https` URL to one. |
| `article_thumbnail_alt_text` | string | Optional alt text for the thumbnail. Needs `article_thumbnail`.                           |

`text` is still required: it is what the Page says above the card. A post
carries one kind of content, so a card cannot go with `image_path` or
`document_path`.

- **What you send is what readers see.** LinkedIn uses these fields as given;
  it does not scrape the page or replace them.
- **The thumbnail is uploaded like an image**, through LinkedIn's Images API,
  only after you confirm. Without one, the card shows the title and the link
  with no image.
- **A thumbnail URL is downloaded once, at preview**, with a plain request that
  carries no credential and no cookie, and its SHA-256 is part of what you
  approve. Confirming uploads those same bytes and never downloads again, so
  the image cannot change between your yes and the post. The URL must be
  `https`, and may not name or resolve to this machine, a private or link-local
  network, or a reserved address. Each redirect, at most five, is checked the
  same way before it is requested. A local
  thumbnail is read again at confirm, and a changed file voids the approval.
- **Format.** JPG, PNG or GIF, judged by the file's content. Many sites serve
  `og:image` as WebP, which LinkedIn does not take: use a JPG or PNG version.
  Downloads are cut off at 10 MB, whatever the server declares, and LinkedIn's limit is about 36 million
  pixels.
- **Size.** LinkedIn's Help recommends 1.91:1, 1200 x 627 px, for a link
  preview. The preview notes any other proportion (LinkedIn shows it padded)
  and any image 200 px wide or less (LinkedIn shows it as a small square at the
  left of the card).

The preview shows the whole card:

```
Card:      article link preview
  URL:          https://www.example.org/blog/a-post
  Title:        How we ship small, auditable connectors
  Description:  A short read on keeping the tool surface small.
  Thumbnail:    og-card.png (PNG, 1200 x 627 px, 84 KB) from https://media.example.org/og-card.png
  Thumb sha256: 3f2a…
  Thumb alt:    The article cover
```

## Comments and personal data

`linkedin_list_comments` shows each author as the URN LinkedIn returns: a member
(`urn:li:person:…`) or an organization (`urn:li:organization:…`), with the
Page's own comments marked. It does not resolve names: the connector requests
no profile data about the people who comment. Bear that in mind when you describe your app to LinkedIn for the
Standard tier, where they ask which commenter fields your app displays.

## Scopes

The setup script requests five scopes, all part of the Community Management
API:

| Scope                        | Why                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------ |
| `w_organization_social`      | Publish posts as the Page                                                            |
| `r_organization_social`      | Read the Page's posts                                                                |
| `w_organization_social_feed` | Comment and reply as the Page                                                        |
| `r_organization_social_feed` | Read comments (LinkedIn answers 403 without it)                                      |
| `rw_organization_admin`      | Find the Pages you administer, the Page analytics, and the organizations you mention |

The consent screen lists them. If your app's Auth tab shows different scope
names, pass `--scopes "…"` to the setup script.

### More scopes than these

To authorize the same app with extra scopes, for instance so another tool of
yours can use the same credential, pass the **whole** list to `--scopes`: the
five above plus the extra ones, not the extra ones alone.

```bash
npx -y -p @pappcorn/linkedin-mcp pappcorn-linkedin-setup \
  --client-id <your-client-id> --client-secret-file <file-holding-only-the-secret> \
  --scopes "w_organization_social r_organization_social w_organization_social_feed r_organization_social_feed rw_organization_admin <extra-scope> <extra-scope>"
```

Keep passing that same list every time you run the setup again. LinkedIn
invalidates your earlier tokens for an app when you authorize it again with a
different set of scopes, so a run with fewer scopes would cut off whatever else
used them. The setup script guards against that: if the credential it is about
to replace has scopes the new run would not request, it names them, prints the
`--scopes` list that keeps them, and stops before opening the consent screen.
Add `--force` to drop them on purpose.

Before it replaces a credential, the script copies it to
`credentials.json.bak-<UTC time>` (chmod 600) in the same folder. Delete the
copy once the new credential works: it holds tokens and the Client Secret too.

## Tokens

LinkedIn access tokens last about **two months**, and a Development-tier app
also gets a refresh token that lasts about **twelve months from the first
authorization** (renewing does not extend it). The connector renews the access
token on its own until then. The setup script reports what LinkedIn issued, and
`linkedin_whoami` always shows both expiry dates. When they run out, run the
setup again. It takes a minute.

## Configuration

| Variable                                                                   | Purpose                                                                                            |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `LINKEDIN_MCP_CREDENTIALS`                                                 | Credential file. Default `~/.config/pappcorn/linkedin-mcp/credentials.json`, written by the setup. |
| `LINKEDIN_ACCESS_TOKEN`                                                    | A token supplied directly. Takes precedence over the file.                                         |
| `LINKEDIN_REFRESH_TOKEN` + `LINKEDIN_CLIENT_ID` + `LINKEDIN_CLIENT_SECRET` | Renewable credential supplied directly. Takes precedence over the file.                            |
| `LINKEDIN_ORGANIZATION_ID`                                                 | The Page to act as. Default: the one the setup recorded.                                           |
| `LINKEDIN_API_VERSION`                                                     | `YYYYMM`. Default `202610`. Raise it if LinkedIn answers 426 for a sunset version.                 |
| `LINKEDIN_MCP_LOG_DIR`                                                     | Where the local publish log goes. Default `~/.local/state/pappcorn/linkedin-mcp`.                  |

## Security

- The credential stays on your machine: in the setup's file (chmod 600) or, as
  a plugin, in your OS keychain. No credential field is ever printed, logged or
  returned by a tool.
- The connector talks to `api.linkedin.com`, `www.linkedin.com` (tokens) and
  LinkedIn's upload URLs. An upload URL that is not https on `linkedin.com` is
  refused before the token is sent. The one exception is an article card's
  thumbnail given as an `https` URL: the connector downloads that image, at
  preview, with no credential, no cookie and nothing about you or the Page.
- The setup script refuses a Client Secret on the command line, where it would
  land in your shell history, and refuses to record a Page you do not
  administer.
- Nothing runs on its own. The connector acts only when asked, and publishes
  only after a confirmed preview.

## Local files

Everything sits under one parent, so there is one place to look:
`~/.config/pappcorn/linkedin-mcp/` (the credential),
`~/.cache/pappcorn/linkedin-mcp/` (renewed access tokens) and
`~/.local/state/pappcorn/linkedin-mcp/` (the publish log).

Deleting them stops this machine, but **the token stays alive until it is
revoked in LinkedIn**. See
[Where the files live, and revoking access](../../docs/setup-linkedin.md#where-the-files-live-and-revoking-access).

## Not in v1

Video, multi-image posts, polls, scheduling, reactions, editing and deleting,
time-bound analytics, posting as a person, and mentioning a person by name or
profile URL (LinkedIn does not offer that lookup to this kind of app).

## Development

```bash
npm test -w @pappcorn/linkedin-mcp     # mocked LinkedIn; no credential needed
npx nx run linkedin-mcp:build          # tsc + the committed plugin bundle
```
