// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { defaultConfig, setConfigValue } from '../../packages/core/src/config/index.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const sha = (text) => createHash('sha256').update(text).digest('hex');
const PAGE = '---\ntitle: Shared\n---\nAlpha body.\n';
const NEXT = '---\ntitle: Shared\n---\nBeta body.\n';
const MESSAGE = 'E_SHA_REQUIRED: Read the page first and pass its sha256 as expectedSha256.';

async function fixture(t, { requireExpectedSha } = {}) {
  const home = await mkdtemp(resolve(tmpdir(), 'ba131-sha-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const vault = resolve(home, 'vault');
  const wiki = resolve(vault, 'wiki');
  await mkdir(resolve(wiki, 'concepts'), { recursive: true });
  await writeFile(resolve(wiki, 'log.md'), '# Wiki log\n');
  await writeFile(resolve(wiki, 'index.md'), '# Wiki Index\n');
  await writeFile(resolve(wiki, 'concepts/shared.md'), PAGE);
  const config = defaultConfig('lite');
  config.vault.path = vault;
  if (requireExpectedSha !== undefined) config.writes = { requireExpectedSha };
  const configFile = resolve(home, 'config.json');
  await writeFile(configFile, JSON.stringify(config));
  const env = {
    HOME: home,
    BRAINATLAS_CONFIG: configFile,
    BRAINATLAS_VAULT: vault,
    PATH: process.env.PATH ?? '',
  };
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve(root, 'packages/mcp/bin/brainatlas-mcp.mjs')],
    cwd: root,
    env,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'ba131-sha-required-test', version: '1.0.0' });
  await client.connect(transport);
  t.after(async () => {
    await client.close();
  });
  return { wiki, vault, env, client, page: resolve(wiki, 'concepts/shared.md'), log: resolve(wiki, 'log.md') };
}

async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  return {
    isError: result.isError === true,
    text: result.content[0].text,
    data: result.isError ? undefined : JSON.parse(result.content[0].text),
  };
}

async function ok(client, name, args = {}) {
  const result = await call(client, name, args);
  assert.equal(result.isError, false, result.text);
  return result.data;
}

test('BA131: overwriting an existing page without expectedSha256 is E_SHA_REQUIRED and writes nothing', async (t) => {
  const { client, page, log } = await fixture(t);
  const logBefore = await readFile(log, 'utf8');
  const result = await call(client, 'wiki_write_page', { path: 'concepts/shared.md', content: NEXT });
  assert.equal(result.isError, true);
  assert.equal(result.text, MESSAGE);
  assert.ok(!result.text.includes(sha(PAGE)), 'the error never contains the current hash');
  assert.equal(await readFile(page, 'utf8'), PAGE);
  assert.equal(await readFile(log, 'utf8'), logBefore);
});

test('BA131: updating an existing page without expectedSha256 is E_SHA_REQUIRED and writes nothing', async (t) => {
  const { client, page, log } = await fixture(t);
  const logBefore = await readFile(log, 'utf8');
  const result = await call(client, 'wiki_update_page', { path: 'concepts/shared.md', content: NEXT });
  assert.equal(result.isError, true);
  assert.equal(result.text, MESSAGE);
  assert.ok(!result.text.includes(sha(PAGE)), 'the error never contains the current hash');
  assert.equal(await readFile(page, 'utf8'), PAGE);
  assert.equal(await readFile(log, 'utf8'), logBefore);
});

test('BA131: creating a page that does not exist needs no expectedSha256', async (t) => {
  const { wiki, client } = await fixture(t);
  const written = await ok(client, 'wiki_write_page', { path: 'concepts/new.md', content: PAGE });
  assert.equal(written.created, true);
  const stored = await readFile(resolve(wiki, 'concepts/new.md'), 'utf8');
  assert.ok(stored.includes('title: Shared'));
  assert.ok(stored.endsWith('Alpha body.\n'));
});

test('BA131: dryRun reports E_SHA_REQUIRED for an existing page and writes nothing', async (t) => {
  const { env, page, log } = await fixture(t);
  const logBefore = await readFile(log, 'utf8');
  const result = spawnSync(
    process.execPath,
    [resolve(root, 'packages/cli/bin/brainatlas.mjs'), 'wiki', 'write', 'concepts/shared.md', '--dry-run'],
    { env, input: NEXT, encoding: 'utf8', shell: false, timeout: 15000 }
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^E_SHA_REQUIRED: .*brainatlas wiki read <path>/u);
  assert.equal(await readFile(page, 'utf8'), PAGE);
  assert.equal(await readFile(log, 'utf8'), logBefore);
});

test('BA131: wiki update needs --expect-sha256 for an existing page and accepts it', async (t) => {
  const { env, page } = await fixture(t);
  const refused = spawnSync(
    process.execPath,
    [resolve(root, 'packages/cli/bin/brainatlas.mjs'), 'wiki', 'update', 'concepts/shared.md'],
    { env, input: 'Beta body.\n', encoding: 'utf8', shell: false, timeout: 15000 }
  );
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^E_SHA_REQUIRED: .*brainatlas wiki read <path>/u);
  assert.equal(await readFile(page, 'utf8'), PAGE);
  const accepted = spawnSync(
    process.execPath,
    [
      resolve(root, 'packages/cli/bin/brainatlas.mjs'),
      'wiki',
      'update',
      'concepts/shared.md',
      '--expect-sha256',
      sha(PAGE),
    ],
    { env, input: 'Beta body.\n', encoding: 'utf8', shell: false, timeout: 15000 }
  );
  assert.equal(accepted.status, 0, accepted.stderr);
  const stored = await readFile(page, 'utf8');
  assert.ok(stored.includes('title: Shared'));
  assert.ok(stored.endsWith('Beta body.\n'));
});

test('BA131: writes.requireExpectedSha false restores the previous overwrite behaviour', async (t) => {
  const { client, page } = await fixture(t, { requireExpectedSha: false });
  const written = await ok(client, 'wiki_write_page', { path: 'concepts/shared.md', content: NEXT });
  assert.equal(written.created, false);
  assert.equal(await readFile(page, 'utf8'), NEXT);
  const updated = await ok(client, 'wiki_update_page', { path: 'concepts/shared.md', content: PAGE });
  assert.equal(updated.updated, true);
  assert.equal(await readFile(page, 'utf8'), PAGE);
});

test('BA131: writes.requireExpectedSha is a known boolean config key and absent means true', () => {
  const config = defaultConfig('lite');
  assert.equal(config.writes, undefined);
  const disabled = setConfigValue(config, 'writes.requireExpectedSha', false);
  assert.equal(disabled.writes.requireExpectedSha, false);
  assert.equal(config.writes, undefined);
  assert.throws(() => setConfigValue(config, 'writes.unknown', true), { code: 'E_CONFIG_KEY' });
});
