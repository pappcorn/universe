// The half of the Dependabot bundle rebuild that runs next to a write token.
// Each test uses a throwaway git repo and real zip files.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { zip } from '../../scripts/build-mcpb.mjs';
import { buildCommit, bump, refusePr } from './dependabot-bundles.mjs';

const root = mkdtempSync(join(tmpdir(), 'dependabot-bundles-'));
after(() => rmSync(root, { recursive: true, force: true }));
for (const who of ['AUTHOR', 'COMMITTER']) {
  process.env[`GIT_${who}_NAME`] = 'test';
  process.env[`GIT_${who}_EMAIL`] = 'test@example.com';
}

const BUNDLE = 'packages/a-mcp/server/mcp.cjs';
let n = 0;
let cwd, base, head;
const git = (...args) =>
  execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
const put = (path, text) => {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), text);
};
const save = () => {
  git('add', '-A');
  git('commit', '-qm', 'x');
  return git('rev-parse', 'HEAD');
};
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const lock = (zod) =>
  json({
    packages: {
      'packages/a-mcp': { name: '@x/a-mcp', version: '0.1.9' },
      'node_modules/zod': { version: zod },
    },
  });
const artifact = (entries, edit = (bytes) => bytes) => {
  const path = join(root, `${++n}.zip`);
  writeFileSync(
    path,
    edit(zip(entries.map(([name, text]) => [name, Buffer.from(text)]))),
  );
  return path;
};
const good = () => artifact([['a-mcp/server/mcp.cjs', 'new']]);
const build = (file, at = head) =>
  buildCommit({ cwd, base, head: at, zip: file, pr: 7 });

beforeEach(() => {
  cwd = join(root, `repo-${++n}`);
  mkdirSync(cwd);
  git('init', '-q', '-b', 'main');
  put(
    'packages/a-mcp/package.json',
    json({ name: '@x/a-mcp', version: '0.1.9' }),
  );
  put(
    'packages/a-mcp/.claude-plugin/plugin.json',
    json({ name: 'a-mcp', version: '0.1.9' }),
  );
  put('packages/a-mcp/src/server.ts', "export const VERSION = '0.1.9';\n");
  put('packages/a-mcp/CHANGELOG.md', '# Changelog\n\n## 0.1.9\n\nFirst.\n');
  put(BUNDLE, 'old');
  chmodSync(join(cwd, BUNDLE), 0o755);
  put(
    '.claude-plugin/marketplace.json',
    json({
      plugins: [
        { name: 'a-mcp', source: './packages/a-mcp', version: '0.1.9' },
        { name: 'b', source: './packages/b', version: '0.1.9' },
      ],
    }),
  );
  put('package-lock.json', lock('1.0.0'));
  base = save();
  git('checkout', '-qb', 'pr');
  put('package-lock.json', lock('1.0.1'));
  head = save();
});

test('commits the bundle and the patch release on top of the PR head', () => {
  const commit = build(good());
  assert.equal(git('rev-parse', `${commit}^`), head);
  assert.equal(git('show', `${commit}:${BUNDLE}`), 'new');
  assert.match(git('ls-tree', commit, BUNDLE), /^100755 /);
  assert.deepEqual(git('diff', '--name-only', head, commit).split('\n'), [
    '.claude-plugin/marketplace.json',
    'package-lock.json',
    'packages/a-mcp/.claude-plugin/plugin.json',
    'packages/a-mcp/CHANGELOG.md',
    'packages/a-mcp/package.json',
    BUNDLE,
    'packages/a-mcp/src/server.ts',
  ]);
  const market = JSON.parse(
    git('show', `${commit}:.claude-plugin/marketplace.json`),
  );
  assert.deepEqual(
    market.plugins.map((p) => p.version),
    ['0.1.10', '0.1.9'],
  );
  assert.match(
    git('show', `${commit}:package-lock.json`),
    /"version": "1\.0\.1"/,
  );
  assert.match(
    git('log', '-1', '--format=%B', commit),
    /a-mcp 0\.1\.9 -> 0\.1\.10[^]*\[dependabot skip\]/,
  );
  assert.equal(
    git('status', '--porcelain'),
    '',
    'the working tree is untouched',
  );
});

test('does nothing when the bundles already match', () => {
  assert.equal(build(artifact([['a-mcp/server/mcp.cjs', 'old']])), null);
});

test('rejects any artifact entry that is not an existing connector bundle', () => {
  for (const name of [
    '../a-mcp/server/mcp.cjs',
    '/a-mcp/server/mcp.cjs',
    'a-mcp/../../x',
    'a-mcp/server/mcp.cjs/../../package.json',
    '.github/workflows/ci.yml',
    'a-mcp/package.json',
    'unknown/server/mcp.cjs',
    'a-mcp/server/mcp.cjs\nb',
  ]) {
    const file = artifact([
      ['a-mcp/server/mcp.cjs', 'new'],
      [name, 'x'],
    ]);
    assert.throws(() => build(file), /unexpected entry|duplicate/, name);
  }
});

test('rejects a symlink, a duplicate, an empty and an oversized bundle', () => {
  const link = artifact([['a-mcp/server/mcp.cjs', '/etc/passwd']], (bytes) => {
    // External attributes of the only central directory record: S_IFLNK | 0777.
    bytes.writeUInt32LE(
      (0o120777 << 16) >>> 0,
      bytes.indexOf('PK\x01\x02', 0, 'latin1') + 38,
    );
    return bytes;
  });
  assert.throws(() => build(link), /not a regular file/);
  const entry = ['a-mcp/server/mcp.cjs', 'new'];
  assert.throws(() => build(artifact([entry, entry])), /duplicate/);
  assert.throws(() => build(artifact([[entry[0], '']])), /empty/);
  assert.throws(
    () => build(artifact([[entry[0], Buffer.alloc(11 * 1024 * 1024)]])),
    /ENOBUFS|maxBuffer/,
  );
});

test('refuses a PR that changes anything but npm manifests', () => {
  put('packages/a-mcp/src/server.ts', 'changed');
  assert.throws(() => build(good(), save()), /more than npm manifests/);
  git('reset', '-q', '--hard', head);
  rmSync(join(cwd, 'package-lock.json'));
  execFileSync('ln', ['-s', '/etc/passwd', join(cwd, 'package-lock.json')]);
  assert.throws(() => build(good(), save()), /more than npm manifests/);
});

test('asks for a rebase when main changed the same connector', () => {
  git('checkout', '-q', 'main');
  put('packages/a-mcp/README.md', 'x');
  base = save();
  assert.throws(() => build(good()), /@dependabot rebase/);
});

test('the lease refuses the push once the branch has moved', () => {
  const remote = join(root, `remote-${++n}.git`);
  execFileSync('git', ['init', '-q', '--bare', remote]);
  const push = (commit) =>
    git(
      'push',
      '-q',
      `--force-with-lease=refs/heads/pr:${head}`,
      remote,
      `${commit}:refs/heads/pr`,
    );
  git('push', '-q', remote, 'pr');
  const commit = build(good());
  push(commit);
  assert.equal(
    git('ls-remote', remote, 'refs/heads/pr').split('\t')[0],
    commit,
  );
  git('push', '-qf', remote, 'main:pr'); // Dependabot rebased meanwhile
  assert.throws(() => push(commit), /stale info/);
});

test('only an open Dependabot npm PR at the built commit qualifies', () => {
  const at = {
    repo: 'o/r',
    sha: 's',
    branch: 'dependabot/npm_and_yarn/routine-1',
  };
  const pr = () => ({
    state: 'open',
    user: { login: 'dependabot[bot]', type: 'Bot' },
    base: { ref: 'main' },
    head: { ref: at.branch, sha: 's', repo: { full_name: 'o/r' } },
  });
  assert.equal(refusePr(pr(), at), null);
  assert.match(refusePr(undefined, at), /no open PR/);
  assert.match(
    refusePr({ ...pr(), user: { login: 'someone', type: 'User' } }, at),
    /author/,
  );
  assert.match(refusePr({ ...pr(), base: { ref: 'dev' } }, at), /against main/);
  const withHead = (head) => ({ ...pr(), head: { ...pr().head, ...head } });
  assert.match(
    refusePr(withHead({ repo: { full_name: 'x/r' } }), at),
    /not in this repository/,
  );
  assert.match(refusePr(withHead({ sha: 'newer' }), at), /moved on/);
  const actions = 'dependabot/github_actions/x';
  assert.match(
    refusePr(withHead({ ref: actions }), { ...at, branch: actions }),
    /npm branch/,
  );
});

test('bump takes a connector name, not a path or a pattern', () => {
  for (const name of ['../a-mcp', 'a.mcp', '.*', '']) {
    assert.throws(() => bump(name, () => null, 'x'), /not a connector name/);
  }
});

// Fails when a connector declares its version in a way the bump cannot follow.
test('every connector in this repo can be bumped', () => {
  const repo = new URL('../../', import.meta.url);
  const read = (path) => {
    try {
      return readFileSync(new URL(path, repo), 'utf8');
    } catch {
      return null;
    }
  };
  const bundles = execFileSync(
    'git',
    ['ls-files', 'packages/*/server/mcp.cjs'],
    { cwd: repo },
  );
  const names = bundles
    .toString()
    .trim()
    .split('\n')
    .map((path) => path.split('/')[1]);
  assert.ok(names.length > 0);
  for (const name of names) {
    const { to, edits } = bump(name, read, 'x');
    assert.ok(edits.size >= 5, name);
    for (const [path, text] of edits) assert.ok(text.includes(to), path);
  }
});
