# Maintaining the catalog

How each product in the `pappcorn-plugins` marketplace is built, versioned,
released, verified and reviewed. This is the maintainer's side of
[CONTRIBUTING.md](../CONTRIBUTING.md): contributors need that file, maintainers
need both.

If you only remember one thing: **for plugin users, merging to `main` is the
release.** A plugin install runs what is committed on `main`, so every rule
below exists to keep what is committed equal to what we think we shipped.

---

## The catalog at a glance

| Product              | Kind                   | Source                                                          | Plugin install runs        | npm                                                      |
| -------------------- | ---------------------- | --------------------------------------------------------------- | -------------------------- | -------------------------------------------------------- |
| `gmail-mcp`          | Connector (MCP server) | [`packages/gmail-mcp`](../packages/gmail-mcp)                   | committed `server/mcp.cjs` | [`@pappcorn/gmail-mcp`][npm-gmail], built at tag         |
| `gsheets-mcp`        | Connector (MCP server) | [`packages/gsheets-mcp`](../packages/gsheets-mcp)               | committed `server/mcp.cjs` | [`@pappcorn/gsheets-mcp`][npm-gsheets], built at tag     |
| `whatsapp-mcp`       | Connector (MCP server) | [`packages/whatsapp-mcp`](../packages/whatsapp-mcp)             | committed `server/mcp.cjs` | [`@pappcorn/whatsapp-mcp`][npm-whatsapp], built at tag   |
| `linkedin-mcp`       | Connector (MCP server) | [`packages/linkedin-mcp`](../packages/linkedin-mcp)             | committed `server/mcp.cjs` | [`@pappcorn/linkedin-mcp`][npm-linkedin], built at tag   |
| `x-mcp`              | Connector (MCP server) | [`packages/x-mcp`](../packages/x-mcp)                           | committed `server/mcp.cjs` | [`@pappcorn/x-mcp`][npm-x], built at tag                 |
| `reminders-mcp`      | Connector (MCP server) | [`packages/reminders-mcp`](../packages/reminders-mcp)           | committed `server/mcp.cjs` | [`@pappcorn/reminders-mcp`][npm-reminders], built at tag |
| `youtube-mcp`        | Connector (MCP server) | [`packages/youtube-mcp`](../packages/youtube-mcp)               | committed `server/mcp.cjs` | [`@pappcorn/youtube-mcp`][npm-youtube], built at tag     |
| `siigo-mcp`          | Connector (MCP server) | [`packages/siigo-mcp`](../packages/siigo-mcp)                   | committed `server/mcp.cjs` | [`@pappcorn/siigo-mcp`][npm-siigo], built at tag         |
| `best-practices-git` | Skill pack             | [`packages/best-practices-git`](../packages/best-practices-git) | the skills, as committed   | not published                                            |
| `cris-asiste`        | Skill pack             | [`packages/cris-asiste`](../packages/cris-asiste)               | the skills, as committed   | not published                                            |
| `finanzas-usa`       | Agent pack             | [`packages/finanzas-usa`](../packages/finanzas-usa)             | the agents, as committed   | not published                                            |
| `product-team`       | Licensed plugin        | a private repository                                            | that repository            | not published                                            |

[npm-gmail]: https://www.npmjs.com/package/@pappcorn/gmail-mcp
[npm-gsheets]: https://www.npmjs.com/package/@pappcorn/gsheets-mcp
[npm-whatsapp]: https://www.npmjs.com/package/@pappcorn/whatsapp-mcp
[npm-linkedin]: https://www.npmjs.com/package/@pappcorn/linkedin-mcp
[npm-x]: https://www.npmjs.com/package/@pappcorn/x-mcp
[npm-reminders]: https://www.npmjs.com/package/@pappcorn/reminders-mcp
[npm-youtube]: https://www.npmjs.com/package/@pappcorn/youtube-mcp
[npm-siigo]: https://www.npmjs.com/package/@pappcorn/siigo-mcp

Every product is listed in
[`.claude-plugin/marketplace.json`](../.claude-plugin/marketplace.json). Its
`version` line there is what a Claude client compares to decide whether an
installed plugin has an update.

---

## Rules that apply to every product

### Two delivery channels

The connectors reach people two ways, and the two are built differently:

- **Plugin install** (`/plugin install <name>@pappcorn-plugins`). The client
  fetches the repository and the connector's `.mcp.json` launches
  `node ${CLAUDE_PLUGIN_ROOT}/server/mcp.cjs`. That file is a self-contained
  esbuild bundle **committed to this repo**: no install step, no dependencies
  resolved on the user's machine. Whatever version of zod or the MCP SDK is
  inside the committed bundle is what plugin users run.
- **npm** (`npx @pappcorn/<name>`). The package's `bin` entries point at
  `dist/`, which `release.yml` builds from a clean checkout of the tagged commit.
  Dependencies resolve at install time.

So a dependency bump that updates the lockfile reaches npm users at the next
release, but reaches plugin users **only** when someone rebuilds the bundle and
commits it. That gap is the most expensive mistake in this repo's history (see
[Failure modes](#failure-modes-weve-already-hit)).

Skill packs have one channel: the plugin install reads their `skills/` folders
directly. Nothing is built.

A connector can add a third channel, the **Claude Desktop extension**
(`.mcpb`), by keeping a manifest at `packages/<name>/mcpb/manifest.json`. The
archive is the manifest plus the same committed `server/mcp.cjs`, packed by
[`scripts/build-mcpb.mjs`](../scripts/build-mcpb.mjs) (zero dependencies,
byte-reproducible). Claude Desktop runs it on the host with its built-in
Node.js, so it is the path for Claude Desktop and Cowork users who have no
Node installed, and the only one that reaches a local app from Cowork without
setup. It ships two ways: [`pages.yml`](../.github/workflows/pages.yml) rebuilds
`https://pappcorn.github.io/universe/extensions/<name>.mcpb` from `main` (the
stable link guides point at), and [`release.yml`](../.github/workflows/release.yml)
attaches `<name>-<version>.mcpb` to a GitHub Release for each tag. Today:
`reminders-mcp` and `youtube-mcp`.

### Version lockstep

A user-visible change to a product bumps its version everywhere it is declared,
in the same PR:

| Where                                        | Connectors | Skill packs | `product-team` |
| -------------------------------------------- | :--------: | :---------: | :------------: |
| `packages/<name>/package.json`               |    yes     |   (none)    |   (not here)   |
| `packages/<name>/.claude-plugin/plugin.json` |    yes     |     yes     |   (not here)   |
| its own `version` line in `marketplace.json` |    yes     |     yes     |  yes, by hand  |
| its workspace entry in `package-lock.json`   |    yes     |   (none)    |   (not here)   |
| `packages/<name>/CHANGELOG.md`               |    yes     | if present  |   (not here)   |
| `packages/<name>/mcpb/manifest.json`         | if present |   (none)    |   (not here)   |

Notes:

- **Without the bump, plugin users never see the change.** The client only
  offers an update when the version moves. A merged fix with an unchanged
  version is invisible to everyone who already installed.
- Bump the lockfile entry by editing its `version` field, not by regenerating
  the lockfile. A regenerated lockfile drags in unrelated churn that depends on
  the npm version used to write it.
- Touch only your product's own line in `marketplace.json`. Other open PRs edit
  neighboring lines; a reformat of the whole file conflicts with all of them.
- Patch for fixes and dependency rebuilds, minor for new tools or new
  behavior. These are all `0.x`, so a minor may change behavior; say so in the
  CHANGELOG.

### The bundle rebuild rule

Any change that can alter a connector's bundle must commit the rebuilt bundle
in the same PR. That means a change under `packages/<name>/src/`, or a change to
a **runtime** dependency (anything in the connector's `dependencies`, today zod
and `@modelcontextprotocol/sdk`, and anything they pull in).

```bash
npm ci --legacy-peer-deps
npx nx run-many -t build      # runs tsc and the esbuild bundle for every connector
git status -- 'packages/*/server/mcp.cjs'
```

Commit whatever bundle changed, and bump that connector's patch version (see
above). The build is deterministic: two clean builds of the same tree are
byte-identical, so any diff you see is real.

Use `npm ci`, not `npm install`. `npm ci` installs exactly what the lockfile
says and never rewrites it. `npm ci` also marks bin scripts executable in your
working tree (for example `packages/gmail-mcp/scripts/mint-token.mjs`); don't
commit that mode change by accident.

The bundles are excluded from Prettier on purpose (see `.prettierignore`):
they must stay byte-for-byte what esbuild emits.

### The drift gate

CI enforces the rule above (added in #86). After the affected build, the `CI`
workflow rebuilds every connector bundle (`npx nx run-many -t bundle`),
whether or not `affected` selected that connector, and fails if any
`packages/*/server/mcp.cjs` differs from the committed one. It also fails if a
package's `.mcp.json` launches `server/mcp.cjs` and that file is not committed,
which is how a new connector would otherwise slip through:

> The committed plugin bundle (packages/&lt;name&gt;/server/mcp.cjs) is out of
> date. …

When it fails, run the three commands in
[the bundle rebuild rule](#the-bundle-rebuild-rule), commit the bundle, bump the
patch version, push. The gate only compares bundles, so lockfile or npm-version
differences cannot trip it.

### Dependabot PRs

When a Dependabot npm PR changes a bundled dependency, its first CI run fails the
drift gate. A few minutes later `@cris-pappcorn` pushes one commit to the PR with
the rebuilt bundles and the patch bump of each connector that changed, in every
lockstep place, and the checks run again on it. **You review and approve it**:
the push dismisses any automatic approval, and merging releases the plugins. If
auto-merge is already armed, your approval is what merges it.

- Your approval is the check on the dependency itself. CI proves the bundle
  matches the lockfile, not that the new version is trustworthy, so look at what
  was bumped and read its changelog.
- If `main` changed a connector whose bundle would be committed, the run fails
  and asks for a rebase. Comment `@dependabot rebase`; the rebuild then runs
  again.
- Use that comment, not **Update branch**. The rebuild only answers Dependabot's
  own pushes.
- Dependabot may force-push over the rebuild commit (it carries
  `[dependabot skip]`). Your own commits don't carry it, so once you push one,
  Dependabot stops rebasing and the rest is by hand.
- Nothing pushed? Open the **Dependabot bundles** run in the Actions tab. If
  lint, tests or the build failed first, the bump itself needs work and no
  bundle is built.
- To do it by hand, follow the rebuild rule above.
  `node .github/scripts/dependabot-bundles.mjs bump <name>` makes the patch bump
  everywhere the version lives; edit the CHANGELOG line it adds.

### Cutting a release

**Connectors** (anything with a `package.json` under `packages/`):

1. Land the version bump on `main` through a PR: all lockstep points, the
   rebuilt bundle, the CHANGELOG entry. **This merge already releases the
   plugin**: plugin users get it on their next marketplace update.
2. Tag the merge commit and push the tag. The tag format is
   `<package-dir>@<version>`:

   ```bash
   git fetch origin && git checkout origin/main
   git tag gsheets-mcp@0.1.2
   git push origin gsheets-mcp@0.1.2
   ```

3. [`release.yml`](../.github/workflows/release.yml) takes it from there.
   For a connector with an `mcpb/manifest.json`, a second job then creates
   the GitHub Release for the tag with `<name>-<version>.mcpb` attached. It
   refuses to publish if the tag's version disagrees with `package.json`, or if
   the tagged commit is not on `main`. It runs `npm ci`, builds and tests the
   whole workspace, then `npm publish --provenance`. It authenticates with
   [npm trusted publishing](#npm-trusted-publishing), which each package needs
   configured on npmjs.com before its tag can publish.
4. Check the result: `npm view @pappcorn/<name> version` shows the new version,
   and the npm page shows the provenance badge. The registry can take a minute
   or two to list a fresh version, so a stale answer right after a green run is
   not a failed publish. Ask for the exact version instead:
   `curl -s -o /dev/null -w '%{http_code}' https://registry.npmjs.org/@pappcorn%2f<name>/<version>`
   returns `200` once it is live.

Tag the same commit that carries the bump, so npm and the plugin ship the same
code under the same number. Never retag a published version; bump and release
again instead.

A tag runs `release.yml` as it was at the tagged commit. Re-running the release
of an old tag therefore uses the old workflow, and a fix to the workflow only
reaches a package through a new version and a new tag.

**Skill packs** have no `package.json`, so `release.yml` does not apply and
there is no tag. Step 1 is the whole release.

**`product-team`** releases from its own repository. See its section below.

### npm trusted publishing

`release.yml` holds no npm token. npm trusts this repository and that one
workflow file, and each run exchanges its GitHub identity (OIDC) for a
short-lived token. npm's reference is
[Trusted publishing for npm packages](https://docs.npmjs.com/trusted-publishers/).

**The trust is configured per package, not per scope or per repository.** A
package that doesn't have it yet cannot be published by a tag: the run fails at
the Publish step with `ENEEDAUTH`. On npmjs.com, as a maintainer of the package,
open the package → **Settings** → **Trusted publishing**, choose **GitHub
Actions**, and fill in exactly this (every field is case-sensitive):

| Field                | Value                                                    |
| -------------------- | -------------------------------------------------------- |
| Organization or user | `pappcorn`                                               |
| Repository           | `universe`                                               |
| Workflow filename    | `release.yml` (the filename only, no path)               |
| Environment name     | leave empty                                              |
| Allowed actions      | allow `npm publish` (direct publishing, not just staged) |

What to know before you do it:

- **The first publish has a deadline.** npm does not check the fields when you
  save. A new configuration must complete one successful publish within 2 days,
  or it expires and has to be deleted and created again. Configure it when the
  release is ready to tag, not before.
- **A saved configuration can't be edited.** Delete it and create a new one.
- **Don't rename `release.yml`.** The filename is part of the trust, for every
  package.
- `repository.url` in the package's `package.json` must match this repository.
- It needs Node 22.14.0 and npm 11.5.1 or later. The workflow checks both before
  it installs anything.

**A brand-new package** can't start this way: the trusted publisher is set in
the settings of a package that already exists on npm. Its first version goes out
by hand, from a maintainer's own npm login with 2FA:

1. From a clean checkout of the merged commit, run `npm ci --legacy-peer-deps`
   and `npx nx run-many -t build test`.
2. In `packages/<name>`, run `npm publish --access public`. Scoped packages are
   private by default, hence the flag. This version has no provenance, because
   no CI run built it.
3. Don't push a tag for that version: `release.yml` would try to publish it
   again and fail.
4. Configure the trusted publisher just before the next version, and release
   that one with a tag like any other.

### Review

[`CODEOWNERS`](../.github/CODEOWNERS) makes **@ni500**, **@lcaloguerea** and
**@cris-pappcorn** the owners of every path, with both humans named explicitly
on the two connectors that hold the most sensitive credentials (`gmail-mcp`,
`whatsapp-mcp`). `main` requires a code-owner approval. Who may approve which
PR, and where the agent maintainer may and may not sign, is spelled out in
[CONTRIBUTING → Who can approve](../CONTRIBUTING.md#who-can-approve). Two files
are humans-only: `.github/workflows/cris-approve.yml` and `.github/CODEOWNERS`.

The agent maintainer has two GitHub identities. `@cris-pappcorn` approves, from
Actions, with the `CRIS_APPROVE_PAT` secret. Everything the agent writes from a
maintainer's machine (comments, pushes, PRs) goes out as the GitHub App
`cris-de-pappcorn[bot]`, with a one-hour installation token scoped to this repo
and minted on demand. No personal access token for the agent lives on a
maintainer's machine. `cris-approve.yml` counts both logins as Cris, so an
App-authored PR always needs a human code owner.

Every PR opens with an assignee and a named human reviewer, even though
CODEOWNERS would request one anyway.

---

## Per product

### gmail-mcp

- **Source:** `packages/gmail-mcp/src` (TypeScript). Setup script:
  `scripts/mint-token.mjs` (bin `pappcorn-gmail-setup`). Tests:
  `packages/gmail-mcp/test`.
- **Ships:** plugin runs the committed `server/mcp.cjs`; npm ships `dist/`,
  `server/`, `scripts/`, README and CHANGELOG. npm bins: `gmail-mcp`,
  `pappcorn-gmail-mcp` (server), `pappcorn-gmail` (CLI), `pappcorn-gmail-setup`.
- **Version lockstep:** `package.json`, `.claude-plugin/plugin.json`, its
  `marketplace.json` line, its `package-lock.json` entry, `CHANGELOG.md`.
- **Release tag:** `gmail-mcp@<version>`.
- **Setup guides:** [setup-google-cloud.md](setup-google-cloud.md) (text) and
  [how-to-gmail.md](how-to-gmail.md) (screenshots), plus
  [install.md](install.md). Update them when the setup script's flags or output
  change, when the plugin's `userConfig` prompts change, when the required
  scopes change, or when Google moves a console screen. Screenshots go stale
  first; recheck them whenever the text changes.
- **Verify end to end:**
  1. From a clone: `npm run gmail -w @pappcorn/gmail-mcp -- whoami` against
     your own account.
  2. From npm, in an empty directory:
     `npx -y -p @pappcorn/gmail-mcp@<version> pappcorn-gmail-setup --help`
     must print usage (this is the #79 regression), and
     `npx -y -p @pappcorn/gmail-mcp@<version> pappcorn-gmail whoami` must name
     your mailbox.
  3. As a plugin: update the marketplace, update or install the plugin, start a
     new session, check `/mcp` shows the server connected, and ask for
     `mail_whoami`.
- **Specific risk:** it can send email. `mail_send` must keep saying, in its
  description, that it confirms first. It never deletes; it labels and
  archives.

### gsheets-mcp

- **Source:** `packages/gsheets-mcp/src`. Setup script:
  `scripts/mint-token.mjs` (bin `pappcorn-gsheets-setup`). Tests:
  `packages/gsheets-mcp/test`. There is no CLI.
- **Ships:** plugin runs the committed `server/mcp.cjs`; npm ships `dist/`,
  `server/`, `scripts/`, README and CHANGELOG. npm bins: `gsheets-mcp`,
  `pappcorn-gsheets-mcp` (server), `pappcorn-gsheets-setup`.
- **Version lockstep:** `package.json`, `.claude-plugin/plugin.json`, `VERSION`
  in `src/version.ts`, its `marketplace.json` line, its `package-lock.json`
  entry, `CHANGELOG.md`. `test/version.test.ts` fails if any of them disagree.
- **Release tag:** `gsheets-mcp@<version>`.
- **Setup guide:** [setup-google-sheets.md](setup-google-sheets.md); the
  package [README → Setup](../packages/gsheets-mcp/README.md#setup) stays the
  canonical reference for the tool list. Update the guide when the setup script, the scopes, the
  `userConfig` prompts or the Google console change. The most common setup
  failure is a missing Drive API enablement (`sheet_locate` and
  `sheet_import_xlsx` need it); keep that called out.
- **Verify end to end:**
  1. From npm, in an empty directory:
     `npx -y -p @pappcorn/gsheets-mcp@<version> pappcorn-gsheets-setup --help`.
  2. As a plugin: update, start a new session, `/mcp` shows it connected, ask
     for `sheet_whoami`, then `sheet_info` on a sheet shared with you. Every
     write tool previews first; check a preview, and only confirm on a scratch
     sheet.
- **Specific risk:** it writes to other people's files. Every write must keep
  its preview-then-confirm flow.

### whatsapp-mcp

- **Source:** `packages/whatsapp-mcp/src`. No setup script: credentials come
  from Meta's developer console. No tests yet.
- **Ships:** plugin runs the committed `server/mcp.cjs`; npm ships `dist/`,
  `server/`, README and CHANGELOG. npm bins: `whatsapp-mcp`,
  `pappcorn-whatsapp-mcp` (server), `pappcorn-whatsapp` (CLI).
- **Version lockstep:** `package.json`, `.claude-plugin/plugin.json`, its
  `marketplace.json` line, its `package-lock.json` entry, `CHANGELOG.md`.
- **Release tag:** `whatsapp-mcp@<version>`.
- **Setup guide:** [setup-meta-whatsapp.md](setup-meta-whatsapp.md), plus
  [install.md](install.md). Update it when the `userConfig` prompts change, when
  the Graph API version the connector targets changes, or when Meta moves a
  console screen. Meta's console changes often; recheck the guide at least
  every quarter even without code changes.
- **Verify end to end:**
  1. From a clone: `npm run whatsapp -w @pappcorn/whatsapp-mcp -- whoami`.
  2. From npm: `npx -y -p @pappcorn/whatsapp-mcp@<version> pappcorn-whatsapp whoami`
     shows your number, its verified name and quality rating.
  3. As a plugin: update, new session, `/mcp` connected, ask for
     `whatsapp_whoami`. Only test a send against a number you own.
- **Specific risk:** a send reaches a real person and can cost money. Send
  tools must keep saying they confirm first.

### linkedin-mcp

- **Source:** `packages/linkedin-mcp/src`. Setup script: `scripts/setup.mjs`
  (bin `pappcorn-linkedin-setup`). Tests: `packages/linkedin-mcp/test`, all
  against a mocked LinkedIn. The CLI is read-only on purpose.
- **Ships:** plugin runs the committed `server/mcp.cjs`; npm ships `dist/`,
  `server/`, `scripts/`, README and CHANGELOG. npm bins: `linkedin-mcp`,
  `pappcorn-linkedin-mcp` (server), `pappcorn-linkedin` (CLI),
  `pappcorn-linkedin-setup`.
- **Version lockstep:** `package.json`, `.claude-plugin/plugin.json`, its
  `marketplace.json` line, its `package-lock.json` entry, `CHANGELOG.md`.
- **Release tag:** `linkedin-mcp@<version>`.
- **Setup guide:** [setup-linkedin.md](setup-linkedin.md), plus
  [install.md](install.md). Update it when the setup script's flags, the
  redirect URL, the scopes or the `userConfig` prompts change, or when LinkedIn
  moves a developer-portal screen or changes the Development and Standard tier
  terms.
- **API version:** the connector pins `LinkedIn-Version` (`DEFAULT_API_VERSION`
  in `src/config.ts`, mirrored in `scripts/setup.mjs`). LinkedIn sunsets
  versions roughly a year after release and answers 426 afterwards. Bump it,
  check the endpoints in `src/core.ts` against the docs, and release, at least
  twice a year.
- **Verify end to end:**
  1. From npm, in an empty directory:
     `npx -y -p @pappcorn/linkedin-mcp@<version> pappcorn-linkedin-setup --help`.
  2. From a clone: `npm run linkedin -w @pappcorn/linkedin-mcp -- whoami` names
     your Page and the token expiry.
  3. As a plugin: update, new session, `/mcp` connected, ask for
     `linkedin_whoami`, then `linkedin_post` without confirming: check the
     preview. Only confirm a post you are willing to leave up on a Page you
     own; the connector cannot delete it.
- **Specific risk:** it publishes as a company, in public, and cannot take it
  back. Both publish tools must keep their preview-then-confirm flow, and the
  gate tests (`test/gate.test.ts`, `test/publish.test.ts`) must stay green.

### x-mcp

- **Source:** `packages/x-mcp/src`. Setup script: `scripts/setup.mjs` (bin
  `pappcorn-x-setup`). Tests: `packages/x-mcp/test`, all against a mocked X;
  the setup test runs the real script against a fake X on loopback. The CLI is
  read-only on purpose, plus a free local `count`.
- **Ships:** plugin runs the committed `server/mcp.cjs`; npm ships `dist/`,
  `server/`, `scripts/`, README and CHANGELOG. npm bins: `x-mcp`,
  `pappcorn-x-mcp` (server), `pappcorn-x` (CLI), `pappcorn-x-setup`.
- **Version lockstep:** `package.json`, `.claude-plugin/plugin.json`, its
  `marketplace.json` line, its `package-lock.json` entry, `CHANGELOG.md`, and
  the version in `src/server.ts`.
- **Release tag:** `x-mcp@<version>`.
- **Setup guide:** [setup-x.md](setup-x.md), plus [install.md](install.md).
  Update it when the setup script's flags, the callback URL, the scopes or the
  `userConfig` prompts change, or when X moves a console screen.
- **Prices and rules X changes on its own:** the prices in `src/text.ts`
  (`PRICE_USD`, `PRICES_CHECKED`) come from docs.x.com's pricing page, which X
  has changed twice in 2026; the length rules come from its counting-characters
  page. Check both, and X's changelog, at least twice a year. OAuth 1.0a is
  retired on 2027-03-31; this connector never used it.
- **Verify end to end:**
  1. From npm, in an empty directory:
     `npx -y -p @pappcorn/x-mcp@<version> pappcorn-x-setup --help`.
  2. From a clone: `npm run x -w @pappcorn/x-mcp -- whoami` names the account
     (X bills about US$0.01).
  3. As a plugin: update, new session, `/mcp` connected, ask for `x_whoami`,
     then `x_post` without confirming: check the preview. Only confirm a post
     you are willing to leave up and pay for; the connector cannot delete it.
- **Specific risk:** it publishes in public, as the account, and every post is
  billed. `x_post` must keep its preview-then-confirm flow, the account guard
  must keep refusing a credential for another handle, and the gate and token
  tests (`test/gate.test.ts`, `test/publish.test.ts`, `test/config.test.ts`)
  must stay green. A lost refresh token chain means running the setup again,
  not a broken connector.

### siigo-mcp

- **Source:** `packages/siigo-mcp/src`. Tests: `packages/siigo-mcp/test`, all
  against a mocked Siigo. The CLI never writes to Siigo; its one write is to the
  local ledger (`ledger settle`), on purpose out of the MCP tools' reach.
- **Ships:** plugin runs the committed `server/mcp.cjs`; npm ships `dist/`,
  `server/`, README and CHANGELOG. npm bins: `siigo-mcp`, `pappcorn-siigo-mcp`
  (server), `pappcorn-siigo` (CLI).
- **Version lockstep:** `package.json`, `.claude-plugin/plugin.json`, its
  `marketplace.json` line, its `package-lock.json` entry, `CHANGELOG.md`, and
  `src/version.ts`.
- **Release tag:** `siigo-mcp@<version>`.
- **Setup guide:** [setup-siigo.md](setup-siigo.md), plus [install.md](install.md).
- **Rules Siigo changes on its own:** the request limits in `src/config.ts`
  (`DEFAULT_RATE_PER_MINUTE`), the list filters each endpoint honours
  (`filtersByCreated` in `src/documents.ts`), which endpoints honour
  `Idempotency-Key` (`idempotency`), and the "What we learned" list in the
  README. Siigo publishes changes in its docs' "Novedades" page; check it at
  least twice a year.
- **Verify end to end, in the sandbox only.** Siigo's sandbox is one company
  shared by every integrator: test data only, nothing real.
  1. `SIIGO_ENVIRONMENT=sandbox SIIGO_MCP_CREDENTIALS=<sandbox file> npm run siigo -w @pappcorn/siigo-mcp -- whoami`
     names `sandbox@siigoapi.com`; the same with `production` must refuse.
  2. As a plugin, in the sandbox: `siigo_create_purchase` with a test supplier,
     confirm, then preview the same supplier invoice again: it must be refused
     as a duplicate. Then `siigo_create_payment_receipt` paying it by its
     supplier invoice number.
  3. Never verify a write against a real company's books.
- **Specific risk:** it writes to a company's books and, with `stamp.send`, to
  the DIAN; nothing it creates can be undone from here. The environment guard
  (`test/config.test.ts`), the gate (`test/gate.test.ts`), the ledger
  (`test/ledger.test.ts`) and the duplicate and unknown-outcome paths
  (`test/tools.test.ts`) must stay green.

### reminders-mcp

- **Source:** `packages/reminders-mcp/src` (TypeScript); the JXA script that
  runs inside Reminders is the fixed string in `src/jxa.ts`. No setup script
  and no credential: macOS's Automation permission is the gate. Tests:
  `packages/reminders-mcp/test`, all against a fake `osascript`. The CLI is
  read-only.
- **Ships:** plugin runs the committed `server/mcp.cjs`; npm ships `dist/`,
  `server/`, README and CHANGELOG (bins `reminders-mcp`,
  `pappcorn-reminders-mcp`, `pappcorn-reminders`); the `.mcpb` packs
  `mcpb/manifest.json` with the same bundle. macOS only.
- **Version lockstep:** `package.json`, `.claude-plugin/plugin.json`,
  `mcpb/manifest.json`, `VERSION` in `src/server.ts`, its `marketplace.json`
  line, its `package-lock.json` entry, `CHANGELOG.md`.
  `test/manifest.test.ts` fails if any of them disagree.
- **Release tag:** `reminders-mcp@<version>`. Also attaches the `.mcpb`.
- **Setup guide:** [setup-apple-reminders.md](setup-apple-reminders.md).
  Update it when Claude Desktop moves the Extensions screen, or macOS changes
  the wording of the Automation prompt.
- **Verify end to end** (on a Mac, against a list you create for the purpose
  and delete afterwards; never against someone's real lists):
  1. From a clone: `npm run reminders -w @pappcorn/reminders-mcp -- whoami`.
  2. As a plugin in Claude Code: install, `/mcp` connected, create, list,
     update and complete a reminder in the scratch list.
  3. As an extension: `npm run mcpb -w @pappcorn/reminders-mcp`, double-click
     the file in `mcpb/dist/`, install, and repeat in a Cowork session.
- **Specific risk:** it writes to a personal database that syncs to every
  device of that person. No tool may delete, and `update_reminder` must keep
  its `destructiveHint`. Reminders' scripting has sharp edges (an
  application-level `reminders.byId` can hang for minutes; dates cannot be
  cleared; due and remind-me dates are one value); they are documented at the
  top of `src/jxa.ts`. Re-check them on each major macOS release.

### youtube-mcp

- **Source:** `packages/youtube-mcp/src`. No credential and no setup script.
  Tests: `packages/youtube-mcp/test`, all against a fake YouTube. The CLI is
  read-only, like the tools.
- **Ships:** plugin runs the committed `server/mcp.cjs`; npm ships `dist/`,
  `server/`, README and CHANGELOG (bins `youtube-mcp`, `pappcorn-youtube-mcp`,
  `pappcorn-youtube`); the `.mcpb` packs `mcpb/manifest.json` with the same
  bundle.
- **Version lockstep:** `package.json`, `.claude-plugin/plugin.json`,
  `mcpb/manifest.json`, `VERSION` in `src/server.ts`, its `marketplace.json`
  line, its `package-lock.json` entry, `CHANGELOG.md`.
  `test/manifest.test.ts` fails if any of them disagree.
- **Release tag:** `youtube-mcp@<version>`. Also attaches the `.mcpb`.
- **Setup guide:** [setup-youtube.md](setup-youtube.md). Update it when Claude
  Desktop moves the Extensions screen or the tool list changes.
- **Verify end to end:**
  1. From a clone: `npm run youtube -w @pappcorn/youtube-mcp -- transcript <link>`
     on one video with uploaded captions and one with only auto-generated
     ones, in two languages.
  2. As a plugin in Claude Code: install, `/mcp` shows
     `plugin:youtube-mcp:youtube` connected, paste a link.
  3. As an extension: `npm run mcpb -w @pappcorn/youtube-mcp`, double-click
     the file in `mcpb/dist/`, install, and paste a link in a chat and in a
     Cowork task.
- **Specific risk:** it depends on how YouTube serves captions, which is not a
  published API and changes without notice. When it breaks, the symptom is an
  empty caption file or a `LOGIN_REQUIRED` on public videos. Fix it by
  following what the YouTube app does, never by working around a check: the
  connector keeps one client identity, no retries and no evasion.

### best-practices-git

- **Source:** `packages/best-practices-git/skills/` (`commit`, `git-pr`,
  `worktree`), plus the helper `scripts/worktree.mjs`.
- **Ships:** skills only. The plugin reads the folders as committed; nothing is
  built, nothing goes to npm, and there is no release tag.
- **Version lockstep:** `.claude-plugin/plugin.json` and its
  `marketplace.json` line.
- **Release:** merge the bump to `main`.
- **Guide:** its [README](../packages/best-practices-git/README.md). Update it
  when a skill is added, renamed, or changes what it refuses to do.
- **Verify end to end:** install the plugin, open a new session in a throwaway
  repository, and run `/best-practices-git:commit` on a small change and
  `/best-practices-git:worktree` to create a branch. Check `/git-pr` refuses to
  push to a protected branch. It drives the `git` and `gh` already on the
  machine; there are no credentials to configure.

### cris-asiste

- **Source:** `packages/cris-asiste/skills/` (`crear-agente`, `crear-skill`,
  `crear-asistente`), written in Spanish for a LATAM audience. Each skill
  folder carries a `SKILL.md` for Claude and a `GUIA.md` for people.
- **Ships:** two packagings from one source. The plugin installs straight from
  `skills/`. For chat users, where plugins do not run, `scripts/build-kits.sh`
  zips each skill (without its `GUIA.md`); the Pages workflow builds the zips
  on every merge to `main` and serves them under
  `https://pappcorn.github.io/universe/kits/`. The zips are never committed.
  Nothing goes to npm, and there is no release tag.
- **Version lockstep:** `.claude-plugin/plugin.json` and its
  `marketplace.json` line.
- **Release:** merge the bump to `main`. That also republishes the zips.
- **Tests:** `npx nx run cris-asiste:test` checks frontmatter, that every
  top-level file in `references/` and `assets/` is named in its `SKILL.md`, privacy rules,
  the zip shape, and the assistant setup script. `npx nx run cris-asiste:build`
  builds the zips locally into `packages/cris-asiste/dist/`.
- **Guides:** each skill's `GUIA.md` and the package README. Update them when a
  skill's flow changes, and when the Claude app moves the screens the guides
  walk through.
- **Verify end to end:** install the plugin, open a new session and say
  "quiero crear un agente". For the chat path, download a zip from the site and
  upload it as a skill in a fresh Claude account.

### finanzas-usa

- **Source:** `packages/finanzas-usa/agents/` (`indexandro`, `tributina`),
  written in Spanish for a LATAM audience living in the United States. They
  are advisors on real money: they never place orders and never file.
- **Ships:** two packagings from one source. The plugin installs the agents
  straight from `agents/`. For people who use a Project in the Claude app,
  `scripts/build-kit.sh` writes each agent body without its frontmatter to
  `kit/instrucciones/`, which is committed so it can be downloaded from GitHub,
  next to the dashboard template in `kit/plantillas/`. Nothing goes to npm, and
  there is no release tag.
- **Version lockstep:** `.claude-plugin/plugin.json`, its `marketplace.json`
  line, and the `<!-- versión: X.Y.Z -->` first line of each agent body (the
  line a Project uses to notice stale pasted instructions). Rebuild the kit in
  the same PR.
- **Release:** merge the bump to `main`.
- **Tests:** `npx nx run finanzas-usa:test` checks frontmatter, version
  lockstep, that the committed kit matches a fresh build, the doctrine that
  must survive any rewrite, and privacy rules. `npx nx run finanzas-usa:kit`
  rebuilds the kit.
- **Guide:** its [README](../packages/finanzas-usa/README.md), including the
  Projects install for people without a terminal. Update it when the Claude
  app moves the screens it walks through, and when Interactive Brokers moves
  the statement menus the agent describes.
- **Verify end to end:** install the plugin, open a new session in an empty
  folder, say "armemos mi plan de retiro", and check the interview writes under
  `vault/2. Areas/Finanzas/retiro/`. Run a monthly review against a sample IBKR
  Activity Statement CSV with made-up numbers, never a real one.
- **Specific risk:** people act on what these agents say. Any change that
  softens a rule (orders, the IPS, the learning-sleeve cap, wash sales, IRS
  citations with the year, sensitive data) needs a human reviewer who reads the
  rule, not only the diff.

### product-team (licensed)

- **Source:** a private repository. The catalog entry points at it, and
  installation requires granted read access to that repository. Without access
  the install fails; that is expected, not broken.
- **Access:** requests go to [cris@pappcorn.com](mailto:cris@pappcorn.com).
- **In this repo:** only its entry in `marketplace.json`. Its `version` line is
  bumped by hand, in a PR here, after each release of the plugin, so clients
  see the update. Keep the description in line with what the plugin does.
- **Verify:** with an account that has access, update the marketplace and check
  the installed version matches the catalog line.

---

## Failure modes we've already hit

**Stale committed bundles (#50, #84).** Runtime dependency bumps (zod 3 to 4,
several MCP SDK releases) merged with the lockfile updated and the bundles
untouched. npm users got the new code at the next release; plugin users kept
running the old bundle for months. #50 was closed without a rebuild, and the
drift came back. The fix is the [rebuild rule](#the-bundle-rebuild-rule), and
the [drift gate](#the-drift-gate) makes it impossible to merge around.

**Dependabot lockfile-only bumps.** This is how the stale bundles happened.
Dependabot updates manifests and the lockfile, never the bundles, and its
routine minor/patch group merges on its own once CI is green. The drift gate
stops that for a bump of a bundled dependency, and
[`dependabot-bundles.yml`](../.github/workflows/dependabot-bundles.yml) then
finishes the PR: see [Dependabot PRs](#dependabot-prs). Dev-only bumps don't
change the bundles and still merge on their own.

**A version that already merged is spent.** #81 put gmail-mcp 0.3.2 on `main`
with the old bundle, and #86 then rebuilt that bundle without bumping. Plugin
updates are keyed on the version, so anyone already on 0.3.2 would never have
received the rebuild. The fix was 0.3.3. Once a version reaches `main`, any
later change to that plugin's shipped files needs a new one, even if npm never
published the first.

**The npx symlink guard (#79).** `pappcorn-gmail-setup` exited 0 without
doing anything when run through `npx`. The script's "was I run directly?"
guard compared `process.argv[1]` to `import.meta.url`; through an installed
bin, `argv[1]` is the `node_modules/.bin` symlink and the module URL is the
real path, so they never matched. Any script exposed as an npm `bin` must
compare real paths on both sides, and should have a test that runs it through
a symlink. The fix for gmail is #81. Verifying from a clone with
`node scripts/...` does not catch this; verify through `npx`.

**A version that didn't move.** A merged change with no version bump never
reaches existing plugin installs. Check the lockstep table on every PR that
changes what a user runs.

**`bin/` at the plugin root (#33).** claude.ai's plugin validation rejects a
plugin with a top-level `bin/` directory. The bundles live in `server/` for
that reason. Don't move them back, and don't add a `bin/` folder to any plugin.

---

## Monthly upkeep

Once a month, ideally the week after the monthly Dependabot run for GitHub
Actions:

- [ ] **Dependabot.** Drain the open PRs. Routine npm bumps merge on their own
      when green; the ones that rebuild a bundle wait for your approval (see
      [Dependabot PRs](#dependabot-prs)).
      Decide on each pending major: merge, defer, or ignore it explicitly. The
      monthly GitHub Actions group always needs a human approval.
- [ ] **Alerts.** Check the repository's Security tab: Dependabot alerts,
      code scanning, secret scanning. If a fix lands in a runtime dependency,
      make sure it reached the bundles and was released on both channels. Never
      discuss an open vulnerability in a public issue or PR; reports go to
      `hola@pappcorn.com`.
- [ ] **Drift.** From a fresh clone of `main`, run the
      [rebuild commands](#the-bundle-rebuild-rule); the bundles must come out
      unchanged. Also check that `npm view @pappcorn/<name> version` matches
      `package.json` on `main` for each connector, and that a
      `<name>@<version>` tag exists for it. A version on `main` with no npm
      release means a tag was never pushed.
- [ ] **Guide links.** Walk each setup guide against the live vendor consoles
      (Google Cloud, Meta for Developers) and click every link in `README.md`,
      `docs/` and the package READMEs. Fix anything that moved.
- [ ] **Site link check.** Every link on the public site must resolve,
      including the skill downloads and the masterclass PDF and map, which
      sent emails link to. A quick pass over both pages:

  ```bash
  base=https://pappcorn.github.io/universe/
  for page in "" masterclass.html; do curl -fsS "$base$page"; done |
    grep -oE '(href|src)="[^"#]+' | cut -d'"' -f2 | sort -u |
    while read -r u; do
      case "$u" in mailto:*) continue ;; http*) ;; *) u="$base$u" ;; esac
      code=$(curl -s -o /dev/null -L -w '%{http_code}' "$u")
      [ "$code" = 200 ] || echo "$code $u"
    done
  ```

  No output means every link answered 200. Some sites refuse scripted requests
  (claude.ai answers 403, LinkedIn 999); open those by hand.

- [ ] **Catalog.** Every `version` line in `marketplace.json` matches its
      product's current release, including `product-team`'s.
