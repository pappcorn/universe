# REVIEW.md: guidance for the automated PR reviewer

This file steers the `claude-review` check (`.github/workflows/claude-code-review.yml`). It is written for the **reviewer**. Contributors should start with [CONTRIBUTING.md](CONTRIBUTING.md), and maintainers with [docs/maintaining.md](docs/maintaining.md); read both when a PR touches what they cover.

The check reads this file **from the base branch**, never from the PR under review. A PR that edits it is reviewed under the rules already on the base branch, and the edit is part of the diff.

## What this repo is

Connectors (MCP servers) and skill packs that strangers install and run on their own machines, with their own credentials, against their own mailboxes, pages and phone numbers. An AI assistant calls the tools, often with arguments it took from content somebody else wrote. Merging to `main` is the release for plugin users, so this review is usually the last check before the code runs on someone's computer.

## What counts as 🔴 Important

- A rule under "The rules that aren't negotiable" in CONTRIBUTING.md is broken.
- A security control the diff adds or changes can be bypassed, or does not do what the code, the docs or the PR body say it does.
- Something reaches a real person, or changes a real account, without the confirmation it should have had, twice, or with content other than what was approved.
- Behaviour breaks for someone who already has the product installed.

Everything else is 🟡 or 🟣.

## How to review: run the change, don't just read it

1. **Execute the changed behaviour in your head.** Take a realistic input and follow it, call by call, to what the user or the remote service ends up seeing. Use what each dependency really returns in the environment the code runs in, not what the code assumes it returns.
2. **Treat stated guarantees as hypotheses.** When a comment, a docstring, a README or the PR body says a property holds, build the input most likely to break it and check the code against that input. A passing test shows only the case it covers.
3. **Look sideways, not only at the diff.** What the diff adds has to agree with what already exists: other callers, sibling connectors that solve the same problem, credential files already on disk, and the docs.

## Where to dig deeper

- **Credentials.** Follow every token, secret and key from where it is read to everywhere it can end up: error messages, thrown API responses, logs, tool results, previews, files and their permissions, child processes. Check which account a credential belongs to and that an existing credential file is not silently overwritten.
- **Outbound requests.** List every host the code can contact and who chooses it: the source, the configuration, the assistant, or a remote server. A connector talks to its vendor's API; any other destination needs a stated reason. For each request, check what it carries and how far the code trusts the other side.
- **Publish and confirm gates.** An outward action must be refused until a person has seen it. What is sent must be exactly what was shown, an approval must not be reusable for something else, and a retry must not send twice. Tool descriptions are part of the gate: they are what tells the model to ask first.
- **Untrusted input.** Tool arguments, message bodies, documents and API responses can be written by a third party. Follow them into file paths, URLs, headers, queries, shell commands and HTML.
- **npm packages and bundles.** Look at what a package will ship (`files`, `bin`, install scripts) and at what a dependency change brings in. The committed `server/mcp.cjs` is generated: review `src/`, and CI checks that the bundle matches it. A user-visible change needs its version bumped in every place docs/maintaining.md lists, or installed users never receive it.
- **Workflows.** Check permissions, which secrets a job can reach, whether code from the PR runs with them, and whether a gate can go green without having done its work.
- **This repo is public.** Real names, emails, phone numbers, account ids or anything that looks like a live credential in code, fixtures, docs or screenshots is 🔴. Do not repeat the value in the review; give only its location.

## Do not report

- Anything CI already enforces: lint, build, type errors, failing tests, an out-of-date bundle. Formatting is not worth a finding either.
- A line-level problem in `server/mcp.cjs`. Report it at the `src/` line it comes from.
- A finding a maintainer already declined with a reason on the PR, unless new commits change that code.
- A check the PR body openly says was not done, such as a path not exercised against a live account. Mention it in the Summary if it matters.
- Wording taste in prose, style outside the diff, micro-performance, and inputs no caller can produce.

## Before you report, verify

Read the code that would make the finding wrong: the caller that validates first, the schema, the type, the test. Report it only if it survives, and say in the same sentence what input triggers it and what happens. If you cannot name the input, it is not a 🔴.

## Re-runs

The check runs again on every push. Review the whole diff and present everything in one pass. If the only new commits are merges from the base branch, still post the full format, with `None.` under `## Findings` when nothing is open. An earlier finding that is still not fixed is still a finding.

## Output

- Keep the `## Findings` / `## Summary` format, with a severity marker and `path:line` on every finding. The check and the review loop both look for it.
- At most 5 🟡 per review, the most useful first. Never drop a 🔴 to keep the review short.
- Leave out empty categories and lists of what is fine. A finding is something to act on.
