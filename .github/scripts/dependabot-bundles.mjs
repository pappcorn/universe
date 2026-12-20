#!/usr/bin/env node
// Rebuilt plugin bundles for Dependabot PRs. Zero dependencies.
//
//   bump <pkg>...   Edit the working tree: the next patch version of each
//                   connector, everywhere the version lives.
//   bump --drifted  The same, for every connector whose committed
//                   server/mcp.cjs differs from the one just built. ci.yml runs
//                   this with NO secrets, then builds again.
//   commit          Turn the bundles ci.yml uploaded into one commit on top of
//                   the PR head. dependabot-bundles.yml runs this next to a
//                   write token, so everything it reads from the PR or from the
//                   artifact is data: nothing is checked out, extracted to disk
//                   or executed. It prints the commit and pushes nothing.
//
// The artifact supplies bundle bytes only. Versions and changelogs are computed
// here, from the PR's own files, and CI then rebuilds the new commit and fails
// if the bundles do not match it.

import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_BYTES = 10 * 1024 * 1024; // per bundle; today's are about 1 MB
const BUNDLE = /^packages\/([a-z0-9-]+)\/server\/mcp\.cjs$/;
// All a Dependabot npm PR may touch before the bundles are added.
const MANIFEST =
  /^(package\.json|package-lock\.json|packages\/[a-z0-9-]+\/package\.json)$/;

const git = (args, opts = {}) =>
  execFileSync('git', args, { maxBuffer: 64 * 1024 * 1024, ...opts });
const gitText = (args, opts) => git(args, opts).toString('utf8').trim();

const escapeRegExp = (text) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/**
 * The next patch release of one connector. `read(path)` returns a file's text,
 * or null if it does not exist. Returns the edits without writing them, and
 * throws if any place that must carry the version does not.
 */
export function bump(pkg, read, note) {
  if (!/^[a-z0-9-]+$/.test(pkg))
    throw new Error(`not a connector name: ${pkg}`);
  const dir = `packages/${pkg}`;
  const dirRe = escapeRegExp(dir);
  const from = JSON.parse(read(`${dir}/package.json`)).version;
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(from);
  if (!m) throw new Error(`${pkg}: cannot patch-bump version ${from}`);
  const to = `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
  const old = escapeRegExp(from);
  const edits = new Map();

  const edit = (path, pattern, required = true) => {
    const text = edits.get(path) ?? read(path);
    const re = new RegExp(pattern, 'g');
    const hits = text === null ? 0 : [...text.matchAll(re)].length;
    if (hits === 0 && !required) return;
    if (hits !== 1) {
      throw new Error(`${path}: expected version ${from} once, found ${hits}`);
    }
    edits.set(
      path,
      text.replace(re, (_, before, after) => before + to + after),
    );
  };

  edit(`${dir}/package.json`, `(\\n  "version": ")${old}(")`);
  edit(`${dir}/.claude-plugin/plugin.json`, `(\\n  "version": ")${old}(")`);
  edit(
    '.claude-plugin/marketplace.json',
    `("source": "\\./${dirRe}",\\s*"version": ")${old}(")`,
  );
  edit(
    'package-lock.json',
    `("${dirRe}": \\{\\s*"name": "[^"]+",\\s*"version": ")${old}(")`,
  );
  if (read(`${dir}/mcpb/manifest.json`) !== null) {
    edit(`${dir}/mcpb/manifest.json`, `(\\n  "version": ")${old}(")`);
  }
  // The version some servers report over MCP, where it tracks package.json.
  for (const file of ['version.ts', 'server.ts']) {
    edit(
      `${dir}/src/${file}`,
      `(\\b(?:VERSION = |version: )')${old}(')`,
      false,
    );
  }

  const log = `${dir}/CHANGELOG.md`;
  const text = read(log);
  const at = text?.indexOf('\n## ') ?? -1;
  if (at < 0) throw new Error(`${log}: no release heading to add ${to} above`);
  edits.set(
    log,
    `${text.slice(0, at)}\n## ${to}\n\n### Changed\n\n- ${note}\n${text.slice(at)}`,
  );
  return { from, to, edits };
}

/** Why this PR must not be touched, or null. `pr` is GitHub's own record. */
export function refusePr(pr, { repo, sha, branch }) {
  if (!pr) return 'there is no open PR for this branch';
  if (pr.user?.login !== 'dependabot[bot]' || pr.user?.type !== 'Bot') {
    return `the PR author is ${pr.user?.login}, not dependabot[bot]`;
  }
  if (pr.head?.repo?.full_name !== repo)
    return 'the head branch is not in this repository';
  if (
    pr.head.ref !== branch ||
    !/^dependabot\/npm_and_yarn\/[\w.@/-]+$/.test(branch)
  ) {
    return `${branch} is not a Dependabot npm branch`;
  }
  if (pr.state !== 'open' || pr.base?.ref !== 'main')
    return 'the PR is not open against main';
  if (pr.head.sha !== sha)
    return `the PR moved on from ${sha}; its newer CI run handles it`;
  return null;
}

/**
 * Read the bundles out of the artifact, in memory. Any entry that is not
 * `<known package>/server/mcp.cjs`, a regular file, appearing once and of a
 * sane size rejects the whole artifact.
 */
export function readBundles(zip, packages) {
  const unzip = (args, maxBuffer) =>
    execFileSync('unzip', [...args], { maxBuffer });
  // upload-artifact keeps the path below the first wildcard of packages/*/…
  const allowed = new Map(packages.map((p) => [`${p}/server/mcp.cjs`, p]));
  const names = unzip(['-Z1', zip], 1024 * 1024)
    .toString('utf8')
    .split('\n')
    .filter(Boolean);
  if (new Set(names).size !== names.length)
    throw new Error('artifact: duplicate entries');
  for (const name of names) {
    if (!allowed.has(name))
      throw new Error(`artifact: unexpected entry ${JSON.stringify(name)}`);
  }
  const bundles = new Map();
  for (const name of names) {
    // "-rw-r--r--  2.0 unx  1234 …": the first character is the file type.
    const mode = unzip(['-Z', '-s', zip, name], 1024 * 1024)
      .toString('utf8')
      .trim();
    if (!/^[-?]/.test(mode))
      throw new Error(`artifact: ${name} is not a regular file`);
    const bytes = unzip(['-p', zip, name], MAX_BYTES); // throws past the limit
    if (!bytes.length) throw new Error(`artifact: ${name} is empty`);
    bundles.set(allowed.get(name), bytes);
  }
  return bundles;
}

/** Build the commit. Returns null when every bundle already matches the head. */
export function buildCommit({ cwd, base, head, zip, pr }) {
  if (!/^[0-9a-f]{40}$/.test(head)) throw new Error('head is not a commit SHA');
  const at = { cwd };
  const fork = gitText(['merge-base', base, head], at);

  // Dependabot's own change: existing manifests, edited in place, nothing else.
  const raw = gitText(
    ['diff', '--raw', '--no-renames', '-z', fork, head],
    at,
  ).split('\0');
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const [oldMode, newMode, , , status] = raw[i].slice(1).split(' ');
    if (
      !MANIFEST.test(raw[i + 1]) ||
      status !== 'M' ||
      oldMode !== '100644' ||
      newMode !== '100644'
    ) {
      throw new Error(
        `the PR changes more than npm manifests: ${JSON.stringify(raw[i + 1])}`,
      );
    }
  }

  const modes = new Map();
  for (const line of gitText(
    ['ls-tree', '-r', head, '--', 'packages'],
    at,
  ).split('\n')) {
    const [meta, path] = line.split('\t');
    if (BUNDLE.test(path)) modes.set(BUNDLE.exec(path)[1], meta.split(' ')[0]);
  }
  const read = (path) => {
    if (!gitText(['ls-tree', head, '--', path], at)) return null;
    return git(['show', `${head}:${path}`], at).toString('utf8');
  };

  const changed = [...readBundles(zip, [...modes.keys()])].filter(
    ([pkg, bytes]) =>
      !git(['show', `${head}:packages/${pkg}/server/mcp.cjs`], at).equals(
        bytes,
      ),
  );
  if (!changed.length) return null;

  const files = new Map(); // path -> content, all folded into one set of edits
  const released = [];
  for (const [pkg, bytes] of changed) {
    // If main has since changed this connector, its next version may be taken.
    if (
      gitText(['diff', '--name-only', fork, base, '--', `packages/${pkg}`], at)
    ) {
      throw new Error(
        `main changed ${pkg} after this PR branched: comment "@dependabot rebase"`,
      );
    }
    const { from, to, edits } = bump(
      pkg,
      (path) => files.get(path) ?? read(path),
      `Updated dependencies (#${pr}). The bundled server was rebuilt with them.`,
    );
    for (const [path, text] of edits) files.set(path, text);
    files.set(`packages/${pkg}/server/mcp.cjs`, bytes);
    released.push(`- ${pkg} ${from} -> ${to}`);
  }

  // Assemble the tree in a throwaway index; no working tree is involved.
  const tmp = mkdtempSync(join(tmpdir(), 'bundles-'));
  try {
    const opts = {
      cwd,
      env: { ...process.env, GIT_INDEX_FILE: join(tmp, 'index') },
    };
    git(['read-tree', head], opts);
    for (const [path, content] of files) {
      const blob = gitText(['hash-object', '-w', '--no-filters', '--stdin'], {
        ...opts,
        input: content,
      });
      const mode = BUNDLE.test(path)
        ? modes.get(BUNDLE.exec(path)[1])
        : '100644';
      if (mode !== '100644' && mode !== '100755')
        throw new Error(`${path}: mode ${mode}`);
      git(['update-index', '--cacheinfo', `${mode},${blob},${path}`], opts);
    }
    const message = [
      'chore(deps): rebuild the plugin bundles',
      '',
      'Dependabot updates the lockfile, not the committed bundles a plugin install',
      'runs. Merging this releases:',
      '',
      ...released,
      '',
      // Lets Dependabot rebase over this commit; the rebuild then runs again.
      '[dependabot skip]',
      '',
    ].join('\n');
    const tree = gitText(['write-tree'], opts);
    return gitText(['commit-tree', tree, '-p', head], {
      ...opts,
      input: message,
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function main([command, ...args]) {
  if (command === 'bump') {
    const drifted = () =>
      gitText(['diff', '--name-only', '--', 'packages/*/server/mcp.cjs'])
        .split('\n')
        .filter(Boolean)
        .map((path) => BUNDLE.exec(path)[1]);
    for (const pkg of args[0] === '--drifted' ? drifted() : args) {
      const read = (path) =>
        existsSync(path) ? readFileSync(path, 'utf8') : null;
      const { from, to, edits } = bump(pkg, read, 'Updated dependencies.');
      for (const [path, text] of edits) writeFileSync(path, text);
      console.log(`${pkg} ${from} -> ${to}`);
    }
  } else if (command === 'commit') {
    const {
      REPO,
      HEAD_SHA,
      HEAD_BRANCH,
      PULLS_JSON,
      BUNDLES_ZIP,
      GITHUB_OUTPUT,
    } = process.env;
    const [pr] = JSON.parse(readFileSync(PULLS_JSON, 'utf8'));
    const refusal = refusePr(pr, {
      repo: REPO,
      sha: HEAD_SHA,
      branch: HEAD_BRANCH,
    });
    if (refusal) return console.log(`::notice::Nothing pushed: ${refusal}.`);
    const commit = buildCommit({
      cwd: process.cwd(),
      base: 'HEAD',
      head: HEAD_SHA,
      zip: BUNDLES_ZIP,
      pr: pr.number,
    });
    if (!commit)
      return console.log('::notice::The committed bundles already match.');
    console.log(gitText(['show', '--stat', '--format=%B', commit]));
    appendFileSync(GITHUB_OUTPUT, `commit=${commit}\n`);
  } else {
    throw new Error(
      'usage: dependabot-bundles.mjs bump <pkg>...|--drifted | commit',
    );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.log(`::error::${String(error.message).replaceAll('\n', ' ')}`);
    process.exitCode = 1;
  }
}
