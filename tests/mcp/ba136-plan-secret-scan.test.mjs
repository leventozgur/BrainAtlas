// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig } from '../../packages/core/src/config/index.mjs';
import { initVault } from '../../packages/core/src/vault/index.mjs';
import { callToolInProcess } from '../../packages/mcp/src/index.mjs';

const SECRET = 'Zq4v9pL3sT7bN2xR8mW5';
const PASSWORD = 'Ab3dE5fG7hJ9kL2mN4pQ6rS8';

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'ba136-plan-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const vault = join(base, 'vault');
  await mkdir(home, { recursive: true });
  await initVault(vault);
  const config = defaultConfig('lite');
  config.vault.path = vault;
  const options = {
    config,
    paths: { vaultDir: vault, stateDir: join(home, 'state') },
    env: { HOME: home, BRAINATLAS_PLATFORM: 'linux' },
  };
  const call = async (name, args = {}) => callToolInProcess(options, name, args);
  const ok = async (name, args = {}) => {
    const result = await call(name, args);
    assert.equal(result.isError, false, result.text);
    return JSON.parse(result.text);
  };
  const fail = async (name, args = {}) => {
    const result = await call(name, args);
    assert.equal(result.isError, true, result.text);
    return result.text;
  };
  const file = (rel) => join(vault, rel);
  return { config, vault, ok, fail, file };
}

test('false positives already in the file do not block planning writes', async (t) => {
  const f = await fixture(t);
  await f.ok('plan_update', { op: 'add_project', slug: 'lock', title: 'Lock', purpose: 'Lock' });
  const project = f.file('planning/projects/lock.md');
  await writeFile(
    project,
    [
      '# PRJ-001 · Lock',
      '',
      'Status: idea',
      '',
      '## Goal',
      '',
      'Notes: `safety.secretFilter: false` and `?sifre=` are inert.',
      '',
      '## Tasks',
      '',
    ].join('\n')
  );
  const added = await f.ok('plan_update', { op: 'add_task', project: 'PRJ-001', title: 'Unblocked' });
  assert.equal(added.file, 'planning/projects/lock.md');
  assert.match(await readFile(project, 'utf8'), /Unblocked/);
  await f.ok('plan_update', { op: 'set_status', project: 'PRJ-001', status: 'ready' });
  assert.match(await readFile(project, 'utf8'), /Status: ready/);
});

test('a secret already in the file does not block a planning rewrite', async (t) => {
  const f = await fixture(t);
  await f.ok('plan_update', { op: 'add_project', slug: 'legacy', title: 'Legacy', purpose: 'Legacy' });
  const project = f.file('planning/projects/legacy.md');
  await writeFile(project, `# PRJ-001 · Legacy\n\nStatus: idea\n\n## Goal\n\napi_key=${SECRET}\n`);
  await f.ok('plan_update', { op: 'set_status', project: 'PRJ-001', status: 'ready' });
  assert.match(await readFile(project, 'utf8'), /Status: ready/);
});

test('a new secret in a planning write is refused with path, line and rule but no value', async (t) => {
  const f = await fixture(t);
  await f.ok('plan_update', { op: 'add_project', slug: 'guard', title: 'Guard', purpose: 'Guard' });
  const project = f.file('planning/projects/guard.md');
  const text = await f.fail('plan_update', { op: 'add_task', project: 'PRJ-001', title: `api_key=${SECRET}` });
  assert.match(
    text,
    /^E_SECRET_DETECTED: write refused because secret-like content was detected \(planning\/projects\/guard\.md line \d+: high-entropy-assignment\)\.$/
  );
  assert.equal(text.includes(SECRET), false);
  assert.equal((await readFile(project, 'utf8')).includes(SECRET), false);
});

test('old occurrences are counted: repeating the same value is refused', async (t) => {
  const f = await fixture(t);
  await f.ok('plan_update', { op: 'add_project', slug: 'multi', title: 'Multi', purpose: 'Multi' });
  const project = f.file('planning/projects/multi.md');
  await writeFile(project, `# PRJ-001 · Multi\n\nStatus: idea\n\n## Goal\n\napi_key=${SECRET}\n\n## Tasks\n`);
  const text = await f.fail('plan_update', { op: 'add_task', project: 'PRJ-001', title: `api_key=${SECRET}` });
  assert.match(text, /high-entropy-assignment\)\.$/);
  assert.equal(text.includes(SECRET), false);
});

test('at most three findings are listed, separated by semicolons', async (t) => {
  const f = await fixture(t);
  await f.ok('plan_update', { op: 'add_project', slug: 'many', title: 'Many', purpose: 'Many' });
  const title = `token=${SECRET} password=${PASSWORD} parola=${SECRET}`;
  const text = await f.fail('plan_update', { op: 'add_task', project: 'PRJ-001', title });
  assert.match(
    text,
    /^E_SECRET_DETECTED: .*\(planning\/projects\/many\.md line \d+: [a-z-]+; planning\/projects\/many\.md line \d+: [a-z-]+; planning\/projects\/many\.md line \d+: [a-z-]+\)\.$/
  );
  assert.equal((text.match(/; /g) ?? []).length, 2);
  assert.equal(text.includes(SECRET) || text.includes(PASSWORD), false);
});

test('secretFilter off disables planning content scans', async (t) => {
  const f = await fixture(t);
  await f.ok('plan_update', { op: 'add_project', slug: 'off', title: 'Off', purpose: 'Off' });
  f.config.safety.secretFilter = false;
  await f.ok('plan_update', { op: 'add_task', project: 'PRJ-001', title: `api_key=${SECRET}` });
  assert.match(await readFile(f.file('planning/projects/off.md'), 'utf8'), /api_key=/);
});

test('other write tools keep the generic secret message', async (t) => {
  const f = await fixture(t);
  assert.equal(
    await f.fail('wiki_write_page', { path: 'concepts/leak.md', content: `# Leak\n\napi_key=${SECRET}\n` }),
    'E_SECRET_DETECTED: write refused because secret-like content was detected.'
  );
});
