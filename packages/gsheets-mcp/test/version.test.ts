// Version lockstep. A plugin client only offers an update when the version
// moves, and npm publishes whatever package.json says, so every place that
// declares the version is checked here rather than trusted.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';

import { VERSION } from '../src/version';

const pkgDir = join(__dirname, '..');
const text = (p: string) => readFileSync(join(pkgDir, p), 'utf8');
const read = (p: string) => JSON.parse(text(p));

it('every place that declares the version agrees with package.json', () => {
  const { version } = read('package.json');
  const entry = read('../../.claude-plugin/marketplace.json').plugins.find(
    (p: { name: string }) => p.name === 'gsheets-mcp',
  );
  const locked = read('../../package-lock.json').packages[
    'packages/gsheets-mcp'
  ];
  const latest = /^## (\S+)/m.exec(text('CHANGELOG.md'))?.[1];
  for (const [where, v] of [
    ['src/version.ts', VERSION],
    ['plugin.json', read('.claude-plugin/plugin.json').version],
    ['marketplace.json', entry?.version],
    ['package-lock.json', locked?.version],
    ['the latest CHANGELOG entry', latest],
  ])
    assert.equal(v, version, `${where} matches package.json`);
});
