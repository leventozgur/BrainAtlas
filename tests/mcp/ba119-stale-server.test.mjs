// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { defaultConfig } from '../../packages/core/src/config/index.mjs';
import { resolvePaths } from '../../packages/core/src/paths/index.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const PAGE = '---\ntype: concept\ntitle: Shared\n---\nAlpha body.\n';
const WRITE_ARGS = {
  wiki_write_page: { path: 'concepts/new.md', content: PAGE },
  wiki_update_page: { path: 'concepts/shared.md', content: PAGE },
  wiki_create: { type: 'concept', name: 'Fresh Page' },
  wiki_add_crosslinks: { path: 'concepts/shared.md' },
  wiki_update_index: {},
  plan_update: { op: 'add_project', slug: 'stale-check', title: 'Stale check', purpose: 'Probe the guard' },
};

async function fixture(t, { serverRelease, installedRelease, gated = true }) {
  const home = await mkdtemp(resolve(tmpdir(), 'ba119-mcp-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = {
    HOME: home,
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_STATE_HOME: join(home, 'state'),
    BRAINATLAS_PLATFORM: 'linux',
    PATH: process.env.PATH ?? '',
  };
  const paths = resolvePaths({ platform: 'linux', env });
  await mkdir(join(paths.releasesDir, installedRelease), { recursive: true });
  await symlink(`releases/${installedRelease}`, paths.currentDir);
  const vault = join(home, 'vault');
  const wiki = join(vault, 'wiki');
  await mkdir(join(wiki, 'concepts'), { recursive: true });
  await mkdir(join(vault, 'planning', 'projects'), { recursive: true });
  await writeFile(join(wiki, 'log.md'), '# Wiki log\n');
  await writeFile(join(wiki, 'index.md'), '# Wiki Index\n');
  await writeFile(join(wiki, 'concepts', 'shared.md'), PAGE);
  await writeFile(join(vault, 'planning', 'backlog.md'), '# Backlog\n');
  const config = defaultConfig('lite');
  config.vault.path = vault;
  config.readOnly = false;
  const configFile = join(home, 'config.json');
  await writeFile(configFile, JSON.stringify(config));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve(root, 'packages/mcp/bin/brainatlas-mcp.mjs')],
    cwd: root,
    env: {
      ...env,
      BRAINATLAS_CONFIG: configFile,
      BRAINATLAS_VAULT: vault,
      ...(gated ? { BRAINATLAS_TEST_SERVER: '1' } : {}),
      BRAINATLAS_TEST_SERVER_RELEASE: serverRelease,
    },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'ba119-test', version: '1.0.0' });
  await client.connect(transport);
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await client.close();
  };
  t.after(close);
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return { isError: result.isError === true, text: result.content[0].text };
  };
  return { paths, wiki, vault, call, close, pid: transport.pid };
}

test('a server older than the installed release refuses every write tool and keeps reading', async (t) => {
  const f = await fixture(t, { serverRelease: '0.1.0-ba119.1', installedRelease: '0.1.0-ba119.2' });
  for (const [name, args] of Object.entries(WRITE_ARGS)) {
    const result = await f.call(name, args);
    assert.equal(result.isError, true, name);
    assert.equal(
      result.text,
      'E_STALE_SERVER: BrainAtlas was updated; restart this agent session. Tell the user: "BrainAtlas was updated. Please close and reopen this agent window so saving to the vault works again."',
      name
    );
  }
  assert.equal((await readdir(join(f.wiki, 'concepts'))).join(), 'shared.md');
  assert.equal(await readFile(join(f.wiki, 'index.md'), 'utf8'), '# Wiki Index\n');
  const read = await f.call('wiki_read_page', { path: 'concepts/shared.md' });
  assert.equal(read.isError, false);
  assert.equal(JSON.parse(read.text).content, PAGE);
  assert.equal((await f.call('wiki_list_pages')).isError, false);
  assert.equal((await f.call('wiki_status')).isError, false);
  assert.equal((await f.call('wiki_query', { query: 'Alpha' })).isError, false);
  assert.equal((await f.call('plan_read')).isError, false);
});

test('a server on the installed release writes, and a later update turns it stale within the cache window', async (t) => {
  const f = await fixture(t, { serverRelease: '0.1.0-ba119.2', installedRelease: '0.1.0-ba119.2' });
  const created = await f.call('wiki_create', { type: 'concept', name: 'Fresh Page' });
  assert.equal(created.isError, false, created.text);
  const written = await f.call('wiki_write_page', { path: 'concepts/new.md', content: PAGE });
  assert.equal(written.isError, false, written.text);
  await mkdir(join(f.paths.releasesDir, '0.1.0-ba119.3'));
  await rm(f.paths.currentDir);
  await symlink('releases/0.1.0-ba119.3', f.paths.currentDir);
  await new Promise((done) => setTimeout(done, 2300));
  const refused = await f.call('wiki_update_index');
  assert.equal(refused.isError, true);
  assert.match(refused.text, /^E_STALE_SERVER: /);
  assert.equal((await f.call('wiki_status')).isError, false);
});

test('a source-tree server without an installed current release never refuses', async (t) => {
  const f = await fixture(t, { serverRelease: '0.1.0-ba119.1', installedRelease: '0.1.0-ba119.1' });
  await rm(f.paths.currentDir);
  const result = await f.call('wiki_write_page', { path: 'concepts/new.md', content: PAGE });
  assert.equal(result.isError, false, result.text);
});

test('the server registers itself privately, removes the entry on exit and never writes the root layout', async (t) => {
  const f = await fixture(t, { serverRelease: '0.1.0-ba119.2', installedRelease: '0.1.0-ba119.2' });
  await f.call('wiki_query', { query: 'Alpha' });
  await f.call('wiki_write_page', { path: 'concepts/new.md', content: PAGE });
  const dir = join(f.paths.stateDir, 'servers');
  const file = join(dir, `${f.pid}.json`);
  const record = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(Object.keys(record).sort(), ['pid', 'release', 'startedAt', 'version']);
  assert.equal(record.pid, f.pid);
  assert.equal(record.version, '0.1.0-ba119.2');
  assert.equal(record.release, '0.1.0-ba119.2');
  assert.ok(Number.isFinite(Date.parse(record.startedAt)));
  if (process.platform !== 'win32') {
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
  }
  const rootNames = await readdir(f.paths.stateDir);
  assert.ok(!rootNames.includes('retrieval-index.json'));
  assert.ok(!rootNames.includes('semantic'));
  await f.close();
  for (let i = 0; i < 40 && (await readdir(dir)).includes(`${f.pid}.json`); i += 1)
    await new Promise((done) => setTimeout(done, 50));
  assert.deepEqual(await readdir(dir), []);
});

test('the injected server release is ignored without the test flag', async (t) => {
  const f = await fixture(t, { serverRelease: '0.1.0-ba119.1', installedRelease: '0.1.0-ba119.2', gated: false });
  const result = await f.call('wiki_write_page', { path: 'concepts/new.md', content: PAGE });
  assert.equal(result.isError, false, result.text);
  assert.deepEqual(await readdir(join(f.paths.stateDir, 'servers')).catch(() => []), []);
});
