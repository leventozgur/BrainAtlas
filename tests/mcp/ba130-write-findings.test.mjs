// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { defaultConfig } from '../../packages/core/src/config/index.mjs';
import { callToolInProcess } from '../../packages/mcp/src/index.mjs';
import { runWikiCommand } from '../../packages/cli/src/wiki.mjs';

const FRONTMATTER =
  '---\ntype: concept\ntitle: Links\ngenerated: "2026-11-01"\nstatus: proposed\nsources: []\nverified: []\nstale_after: P90D\naliases: []\nkeywords: []\n---\n';

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'ba130-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const vault = join(base, 'vault');
  const wiki = join(vault, 'wiki');
  await mkdir(join(home, 'state'), { recursive: true });
  await mkdir(join(wiki, 'concepts'), { recursive: true });
  await writeFile(join(wiki, 'index.md'), '# Wiki Index\n');
  await writeFile(join(wiki, 'log.md'), '# Wiki log\n');
  await writeFile(join(wiki, 'concepts/existing.md'), '---\ntitle: Existing\n---\nBody.\n');
  const config = defaultConfig('lite');
  config.vault.path = vault;
  config.writes = { requireExpectedSha: false };
  const options = {
    config,
    paths: { vaultDir: vault, stateDir: join(home, 'state') },
    env: { HOME: home, BRAINATLAS_PLATFORM: 'linux' },
  };
  const env = {
    HOME: home,
    BRAINATLAS_PLATFORM: 'linux',
    BRAINATLAS_OFFLINE: '1',
    BRAINATLAS_VAULT: vault,
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_STATE_HOME: join(home, 'state'),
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
  return { wiki, env, ok };
}

test('BA130 write returns empty findings for a clean page', async (t) => {
  const { ok } = await fixture(t);
  const result = await ok('wiki_write_page', { path: 'concepts/clean.md', content: `${FRONTMATTER}Body.\n` });
  assert.deepEqual(result.okfFindings, []);
  assert.deepEqual(result.linkFindings, []);
});

test('BA130 CLI wiki write --json keeps one okfFindings array and adds linkFindings when a link is broken', async (t) => {
  const { env } = await fixture(t);
  const clean = await runWikiCommand(['write', 'concepts/cli-clean.md', '--json'], {
    env,
    stdin: `${FRONTMATTER}Body.\n`,
  });
  assert.equal(clean.sub, 'write');
  assert.ok(Array.isArray(clean.value.okfFindings));
  assert.deepEqual(clean.value.linkFindings, []);
  assert.equal((JSON.stringify(clean.value).match(/"okfFindings"/gu) ?? []).length, 1);
  const broken = await runWikiCommand(['write', 'concepts/cli-broken.md', '--json'], {
    env,
    stdin: `${FRONTMATTER}[gone](gone.md)\n`,
  });
  assert.deepEqual(broken.value.linkFindings, [{ target: 'concepts/gone.md', severity: 'error', rule: 'broken-link' }]);
  assert.equal((JSON.stringify(broken.value).match(/"okfFindings"/gu) ?? []).length, 1);
});

test('BA130 write resolves local links from the page folder and ignores external, anchor and non-markdown targets', async (t) => {
  const { ok } = await fixture(t);
  const body = [
    'UNIQUE BODY TEXT',
    '[missing](missing.md)',
    '[again](missing.md)',
    '[fragment](also-missing.md#part)',
    '[query](query-missing.md?x=1)',
    '[existing](existing.md)',
    '[self](links.md)',
    '[external](https://example.com/a.md)',
    '[ftp](ftp://example.com/a.md)',
    '[network](//example.com/a.md)',
    '[anchor](#part)',
    '[text](note.txt)',
    '[outside](../outside.md)',
    '',
  ].join('\n');
  const result = await ok('wiki_write_page', { path: 'concepts/links.md', content: `${FRONTMATTER}${body}` });
  assert.deepEqual(result.linkFindings, [
    { target: 'concepts/missing.md', severity: 'error', rule: 'broken-link' },
    { target: 'concepts/also-missing.md', severity: 'error', rule: 'broken-link' },
    { target: 'concepts/query-missing.md', severity: 'error', rule: 'broken-link' },
    { target: 'outside.md', severity: 'error', rule: 'broken-link' },
  ]);
  assert.equal(JSON.stringify(result).includes('UNIQUE BODY TEXT'), false);
});

test('BA130 update and create return findings for the body they write', async (t) => {
  const { ok } = await fixture(t);
  await ok('wiki_write_page', { path: 'concepts/updated.md', content: `${FRONTMATTER}Body.\n` });
  const updated = await ok('wiki_update_page', {
    path: 'concepts/updated.md',
    patch: { append: '\n[gone](gone.md)\n' },
  });
  assert.deepEqual(updated.linkFindings, [{ target: 'concepts/gone.md', severity: 'error', rule: 'broken-link' }]);
  assert.ok(Array.isArray(updated.okfFindings));

  const replaced = await ok('wiki_update_page', {
    path: 'concepts/updated.md',
    content: `${FRONTMATTER}[old](old.md)\n`,
  });
  assert.deepEqual(replaced.linkFindings, [{ target: 'concepts/old.md', severity: 'error', rule: 'broken-link' }]);
  assert.ok(Array.isArray(replaced.okfFindings));

  const created = await ok('wiki_create', {
    type: 'concept',
    name: 'Linked Page',
    content: '---\ntitle: Linked Page\n---\n[gone](gone.md)\n[self](linked-page.md)\n',
  });
  assert.deepEqual(created.linkFindings, [{ target: 'concepts/gone.md', severity: 'error', rule: 'broken-link' }]);
  assert.ok(Array.isArray(created.okfFindings));
});

test('BA130 a link through a symlink out of the wiki and unsafe targets are broken', async (t) => {
  const { wiki, ok } = await fixture(t);
  const outside = join(dirname(wiki), 'outside.md');
  await writeFile(outside, '---\ntitle: Outside\n---\nBody.\n');
  await symlink(outside, join(wiki, 'concepts/linked.md'));
  const result = await ok('wiki_write_page', {
    path: 'concepts/unsafe.md',
    content: `${FRONTMATTER}[symlink](linked.md)\n[windows](..\\..\\x.md)\n[absolute](/etc/passwd.md)\n`,
  });
  assert.deepEqual(result.linkFindings, [
    { target: 'concepts/linked.md', severity: 'error', rule: 'broken-link' },
    { target: 'concepts/..\\..\\x.md', severity: 'error', rule: 'broken-link' },
    { target: 'concepts/etc/passwd.md', severity: 'error', rule: 'broken-link' },
  ]);
});

test('BA130 findings use the written frontmatter and dry-run reports them without writing', async (t) => {
  const { wiki, ok } = await fixture(t);
  const written = await ok('wiki_write_page', {
    path: 'concepts/confirmed.md',
    content:
      '---\ntype: concept\ntitle: Confirmed\nstatus: confirmed\nsources: []\nverified: []\nstale_after: P90D\naliases: []\nkeywords: []\n---\nBody.\n',
  });
  assert.ok(written.okfFindings.some(({ rule, severity }) => rule === 'confirmed.unverified' && severity === 'warn'));

  const dry = await ok(
    'wiki_write_page',
    { path: 'concepts/dry.md', content: `${FRONTMATTER}[gone](gone.md)\n` },
    { dryRun: true }
  );
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.linkFindings, [{ target: 'concepts/gone.md', severity: 'error', rule: 'broken-link' }]);
  assert.ok(Array.isArray(dry.okfFindings));
  await assert.rejects(readFile(join(wiki, 'concepts/dry.md')), { code: 'ENOENT' });
});
