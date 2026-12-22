# Changelog

All notable changes to `@pappcorn/linkedin-mcp`. This project follows
[semantic versioning](https://semver.org/).

## 0.3.3

### Changed

- Updated dependencies (#132). The bundled server was rebuilt with them.

## 0.3.2

### Security

- **Dependencies updated to their patched releases.** The bundled server now
  carries zod 4.6.7, fast-uri 3.1.9 and MCP SDK 1.32.2. The tools are
  unchanged.

## 0.3.1

### Fixed

- **The setup script no longer drops scopes in silence.** LinkedIn invalidates
  a member's earlier tokens for an app when they authorize it again with a
  different set of scopes. If the credential at the output path, from the same
  app, has scopes the
  new run would not request (for example, it was authorized with extra scopes
  through `--scopes`, and the setup is run again with the defaults), the script
  now names them, prints the `--scopes` list that keeps them, and exits before
  the consent screen without changing anything. `--force` drops them on
  purpose. This is a change in behavior: a run that used to go ahead now stops.
- **The credential being replaced is kept.** Before writing the new one, the
  setup script copies the old file to `credentials.json.bak-<UTC time>`
  (chmod 600) in the same folder.

### Docs

- How to authorize with scopes beyond the default five, and why the same full
  list must be passed on every later run.

## 0.3.0

### Added

- **Article posts: a link with its preview card.** `linkedin_post` takes
  `article_url`, `article_title`, `article_description`, `article_thumbnail`
  and `article_thumbnail_alt_text`, and publishes the post with
  `content.article`. LinkedIn's Posts API does not build a card from a link in
  the text, so the card's fields are given, and the thumbnail is uploaded
  through the Images API after confirmation. A card is exclusive with an image
  or a document.
- **The preview shows the whole card**: URL, title, description, and the
  thumbnail's name, format, pixel size, weight, source and SHA-256. It notes a
  missing thumbnail, a proportion other than LinkedIn's recommended 1.91:1, and
  an image 200 px wide or less.
- **The confirm token covers every field of the card** and the thumbnail's
  bytes. A thumbnail given as an `https` URL is downloaded once, at preview,
  with no credential, and confirming uploads exactly those bytes. A local
  thumbnail is read again at confirm, and a changed file is refused.
- Thumbnails are checked by content (JPG, PNG or GIF; WebP is refused with a
  clear message), capped at 10 MB to download, and refused over LinkedIn's
  pixel limit, which is enforced on the decoded body as it streams in. A
  thumbnail URL must be `https` and may not name or resolve to this machine, a
  private or link-local network, or a multicast or reserved address. Redirects
  are followed by hand, at most five, and each target is checked the same way
  before it is requested.

### Changed

- A post too long for LinkedIn is refused in the preview when it has a card
  thumbnail to upload, as it already was with an image or a document.

## 0.2.0

### Added

- **Mentions in posts and comments.** Write `@[Name](target)` in the text and
  the published post or comment tags that organization or person: linked,
  clickable, and notifying them. The target is the address of a LinkedIn
  company, school or showcase page, pasted from the browser as it is (any LinkedIn host,
  sub-page, query string or trailing slash), `urn:li:organization:<id>` or
  `urn:li:person:<id>`. In a post the mention is written in LinkedIn's post
  markup; in a comment it becomes a Comments API attribute whose offsets count
  UTF-16 code units.
- **Organizations are looked up, and LinkedIn's name is what gets published.**
  A mention only links when its text is the organization's exact name, so the
  connector uses the `localizedName` LinkedIn returns and the preview shows it
  next to what was typed.
- **The preview lists every mention** (name, kind, URN), and warns when a
  name holds a character post markup reserves, since LinkedIn's match on an
  escaped name is unverified.
- **What the preview resolved is kept with the confirm token.** Confirming
  redeems the token first, so a wrong or expired one is refused without any
  call to LinkedIn, and then publishes exactly the mentions that were shown,
  with no new lookup. Each distinct target is looked up once, at most three at
  a time, and a mention of your own Page, by URN or by its address, costs no
  extra call.
- **A 1,250-character limit for comments**, the limit of LinkedIn's own
  interface, checked in the preview on the text with each mention expanded to
  LinkedIn's name for it.
- **When a post's commentary, as LinkedIn receives it, is over 3,000
  characters** (escapes and mention markup included), the preview warns that
  LinkedIn may refuse it at publish time. With an image or document attached it
  refuses instead, before any token, so a file is never uploaded for a post
  LinkedIn then rejects.

### Changed

- **A mention that does not resolve fails the whole call** and names the
  mention; nothing is published. That covers an unknown vanity name (LinkedIn
  answers 200 with no results), an organization id the authorizing member does
  not administer, including a numeric `linkedin.com/company/<id>` address
  (LinkedIn answers 403 to any other id), a member's profile URL (LinkedIn
  offers no lookup of people), a legacy `urn:li:organizationBrand:<id>`, and
  anything else written as `@[Name](…)` that is not an accepted target,
  including near misses (a space between `]` and `(` or between `@` and `[`,
  a missing `)`). Only a
  link to another website, `@[x](https://example.com)`, and a bare `@handle`
  stay plain text, as before.
- **Token renewal is single-flight.** Requests that run at the same time and
  all hit a 401 share one renewal and one cache write, and the token cache is
  written atomically.

## 0.1.0

### Added

- **First release.** Publish to an organization's LinkedIn Page through the
  official Community Management API: text posts, one image, or one document
  (a PDF shows as a carousel). Read the Page's posts and their comments,
  comment and reply as the Page, and read the follower count and organic share
  statistics.
- **Every post and comment is two-phase.** A preview first, then a random,
  single-use, 15-minute `confirm_token` bound to the exact content, including
  the SHA-256 of any attached file.
- **`pappcorn-linkedin-setup`**, a zero-dependency OAuth setup with a local
  callback on `http://localhost:8919/callback`. It records the Page you
  administer and refuses one you do not.
- **One place for local files:** `~/.config/pappcorn/linkedin-mcp/`,
  `~/.cache/pappcorn/linkedin-mcp/` and `~/.local/state/pappcorn/linkedin-mcp/`.
- **A read-only CLI**, `pappcorn-linkedin`: `whoami`, `posts`, `comments`,
  `stats`. Publishing is MCP-only, behind the gate.
