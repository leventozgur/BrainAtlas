// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig } from '../../packages/core/src/config/index.mjs';
import { callToolInProcess } from '../../packages/mcp/src/index.mjs';

const INDEX = '# My Index\n\n## Concepts\n\n- [Older](concepts/older.md) — hand note\nnotes paragraph\n';

async function fixture(t, { index = INDEX } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'ba127-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const vault = join(base, 'vault');
  const wiki = join(vault, 'wiki');
  await mkdir(join(home, 'state'), { recursive: true });
  await mkdir(join(wiki, 'concepts'), { recursive: true });
  if (index !== null) await writeFile(join(wiki, 'index.md'), index);
  await writeFile(join(wiki, 'log.md'), '# Wiki log\n');
  const config = defaultConfig('lite');
  config.vault.path = vault;
  config.writes = { requireExpectedSha: false };
  const options = {
    config,
    paths: { vaultDir: vault, stateDir: join(home, 'state') },
    env: { HOME: home, BRAINATLAS_PLATFORM: 'linux' },
  };
  const call = async (name, args = {}, settings = {}) => {
    const result = await callToolInProcess({ ...options, ...settings }, name, args);
    return result.isError ? { error: result.text } : JSON.parse(result.text);
  };
  const ok = async (name, args = {}, settings = {}) => {
    const value = await call(name, args, settings);
    assert.equal(value.error, undefined, `${name}: ${value.error}`);
    return value;
  };
  return { wiki, ok };
}

const actions = async (wiki) =>
  (await readFile(join(wiki, 'log.md'), 'utf8'))
    .split('\n')
    .map((line) => line.match(/"action":"([^"]+)"/u)?.[1])
    .filter(Boolean);

test('wiki_write_page adds the index line of a created page in the same write lock', async (t) => {
  const { wiki, ok } = await fixture(t);
  const result = await ok('wiki_write_page', {
    path: 'concepts/new.md',
    content: '---\ntitle: New Page\ntags: [alpha]\nsummary: Summary text\n---\nBody.\n',
  });
  assert.equal(result.created, true);
  assert.equal(result.indexed, true);
  const index = await readFile(join(wiki, 'index.md'), 'utf8');
  assert.ok(index.startsWith('# My Index\n\n## Concepts\n\n- [Older](concepts/older.md) — hand note\n'), index);
  assert.ok(index.endsWith('notes paragraph\n'), index);
  assert.ok(index.includes('- [New Page](concepts/new.md) — Summary text #alpha'), index);
  assert.deepEqual(await actions(wiki), ['write-page', 'update-index']);
});

test('wiki_write_page without a title uses the path and keeps every index line', async (t) => {
  const { wiki, ok } = await fixture(t);
  const result = await ok('wiki_write_page', { path: 'concepts/plain.md', content: 'Body.\n' });
  assert.equal(result.indexed, true);
  const index = await readFile(join(wiki, 'index.md'), 'utf8');
  for (const line of INDEX.split('\n')) assert.ok(index.includes(line), line);
  assert.ok(index.includes('- [concepts/plain.md](concepts/plain.md)'), index);
});

test('wiki_write_page creates a fresh index when the index is missing', async (t) => {
  const { wiki, ok } = await fixture(t, { index: null });
  const result = await ok('wiki_write_page', { path: 'concepts/first.md', content: 'Body.\n' });
  assert.equal(result.indexed, true);
  assert.equal(
    await readFile(join(wiki, 'index.md'), 'utf8'),
    '# Wiki Index\n\n## concepts\n\n- [concepts/first.md](concepts/first.md)\n'
  );
});

test('wiki_write_page overwriting a page leaves the index untouched', async (t) => {
  const { wiki, ok } = await fixture(t);
  await writeFile(join(wiki, 'concepts/older.md'), '---\ntitle: Older\n---\nOld.\n');
  const result = await ok('wiki_write_page', {
    path: 'concepts/older.md',
    content: '---\ntitle: Older\n---\nNew.\n',
  });
  assert.equal(result.created, false);
  assert.equal('indexed' in result, false);
  assert.equal(await readFile(join(wiki, 'index.md'), 'utf8'), INDEX);
  assert.deepEqual(await actions(wiki), ['write-page']);
});

test('wiki_write_page does not rewrite an index that already links the path', async (t) => {
  const linked = '# My Index\n\n## Concepts\n\n- [Mine](concepts/mine.md) — mine\n';
  const { wiki, ok } = await fixture(t, { index: linked });
  const result = await ok('wiki_write_page', { path: 'concepts/mine.md', content: 'Body.\n' });
  assert.equal(result.created, true);
  assert.equal('indexed' in result, false);
  assert.equal(await readFile(join(wiki, 'index.md'), 'utf8'), linked);
  assert.deepEqual(await actions(wiki), ['write-page']);
});

test('wiki_write_page dryRun writes neither the page nor the index nor a log line', async (t) => {
  const { wiki, ok } = await fixture(t);
  const before = await stat(join(wiki, 'index.md'));
  const result = await ok('wiki_write_page', { path: 'concepts/dry.md', content: 'Body.\n' }, { dryRun: true });
  assert.equal(result.dryRun, true);
  assert.equal(result.created, true);
  assert.equal('indexed' in result, false);
  await assert.rejects(readFile(join(wiki, 'concepts/dry.md')));
  assert.equal(await readFile(join(wiki, 'index.md'), 'utf8'), INDEX);
  assert.equal((await stat(join(wiki, 'index.md'))).mtimeMs, before.mtimeMs);
  assert.deepEqual(await actions(wiki), []);
});

test('wiki_write_page does not index a non-indexable path', async (t) => {
  const { wiki, ok } = await fixture(t);
  const result = await ok('wiki_write_page', { path: 'concepts/line\u2028break.md', content: 'Body.\n' });
  assert.equal(result.created, true);
  assert.equal('indexed' in result, false);
  assert.equal(await readFile(join(wiki, 'index.md'), 'utf8'), INDEX);
  assert.deepEqual(await actions(wiki), ['write-page']);
});
