// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { appendLog, initVault } from '../../packages/core/src/index.mjs';
import { defaultConfig } from '../../packages/core/src/config/index.mjs';
import { callToolInProcess } from '../../packages/mcp/src/index.mjs';
import { cleanEnv } from '../cli/clean-env.mjs';

const BIN = resolve('packages/cli/bin/brainatlas.mjs');
const PAGE = '---\ntype: concept\ntitle: Noted\n---\nBody.\n';

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'ba128-log-note-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const vault = join(base, 'vault');
  await mkdir(home, { recursive: true });
  await initVault(vault);
  const config = defaultConfig('lite');
  config.vault.path = vault;
  config.writes = { requireExpectedSha: false };
  const configFile = join(home, 'brainatlas.json');
  await writeFile(configFile, JSON.stringify(config));
  const cliEnv = cleanEnv({
    HOME: home,
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_STATE_HOME: join(home, 'state'),
    BRAINATLAS_PLATFORM: 'linux',
    BRAINATLAS_OFFLINE: '1',
    BRAINATLAS_CONFIG: configFile,
    PATH: process.env.PATH || '/usr/bin:/bin',
  });
  return {
    vault,
    cliEnv,
    options: { config, paths: { vaultDir: vault, stateDir: join(home, 'state') }, env: { HOME: home } },
  };
}

async function ok(options, name, args) {
  const result = await callToolInProcess(options, name, args);
  assert.equal(result.isError, false, result.text);
  return JSON.parse(result.text);
}

async function failed(options, name, args) {
  const result = await callToolInProcess(options, name, args);
  assert.equal(result.isError, true, result.text);
  return result.text;
}

const records = (log) =>
  log
    .split('\n')
    .filter((line) => line.startsWith('- ') && line.includes(' {'))
    .map((line) => JSON.parse(line.slice(line.indexOf('{'))));

const recordFor = (log, action, path) =>
  records(log).find((record) => record.action === action && record.path === path);

test('write, update and create store a trimmed logNote only in their own log record', async (t) => {
  const f = await fixture(t);
  const written = await ok(f.options, 'wiki_write_page', {
    path: 'concepts/noted.md',
    content: PAGE,
    logNote: '  Added noted page  ',
  });
  assert.equal(written.created, true);
  let log = await readFile(join(f.vault, 'wiki/log.md'), 'utf8');
  assert.match(
    log,
    /^- \d{4}-\d{2}-\d{2}T[\d:.]+Z \{"action":"write-page","path":"wiki\/concepts\/noted\.md","note":"Added noted page"\}$/mu
  );
  assert.equal(recordFor(log, 'update-index', 'wiki/index.md').note, undefined);

  const updated = await ok(f.options, 'wiki_update_page', {
    path: 'concepts/noted.md',
    patch: { append: '\nMore.\n' },
    logNote: 'Added evidence',
  });
  assert.equal(updated.updated, true);
  log = await readFile(join(f.vault, 'wiki/log.md'), 'utf8');
  assert.deepEqual(recordFor(log, 'update-page', 'wiki/concepts/noted.md'), {
    action: 'update-page',
    path: 'wiki/concepts/noted.md',
    note: 'Added evidence',
  });

  await ok(f.options, 'wiki_create', { type: 'entity', name: 'Noted Entity', content: 'Body.', logNote: 'New entity' });
  log = await readFile(join(f.vault, 'wiki/log.md'), 'utf8');
  assert.deepEqual(recordFor(log, 'create-entity', 'wiki/entities/noted-entity.md'), {
    action: 'create-entity',
    path: 'wiki/entities/noted-entity.md',
    note: 'New entity',
  });
});

test('without logNote the record is byte-for-byte the previous shape', async (t) => {
  const f = await fixture(t);
  await ok(f.options, 'wiki_write_page', { path: 'concepts/plain.md', content: PAGE });
  const log = await readFile(join(f.vault, 'wiki/log.md'), 'utf8');
  const line = log.split('\n').find((row) => row.includes('"action":"write-page"'));
  assert.match(line, /^- \d{4}-\d{2}-\d{2}T[\d:.]+Z \{"action":"write-page","path":"wiki\/concepts\/plain\.md"\}$/u);
});

test('invalid notes fail before writing a page, index or log line', async (t) => {
  const f = await fixture(t);
  const logBefore = await readFile(join(f.vault, 'wiki/log.md'), 'utf8');
  const indexBefore = await readFile(join(f.vault, 'wiki/index.md'), 'utf8');
  const invalid = [
    '',
    '   ',
    'a'.repeat(301),
    'line\nbreak',
    'line\rbreak',
    'line\u0085break',
    'line\u2028break',
    'line\u2029break',
    'line\u0001break',
    'line\u009fbreak',
  ];
  for (const logNote of invalid) {
    assert.match(
      await failed(f.options, 'wiki_write_page', { path: 'concepts/bad.md', content: PAGE, logNote }),
      /E_INVALID_INPUT/
    );
  }
  assert.match(
    await failed(f.options, 'wiki_write_page', {
      path: 'concepts/bad.md',
      content: PAGE,
      logNote: `token: ${['ghp', 'a'.repeat(36)].join('_')}`,
    }),
    /E_SECRET_DETECTED/
  );
  await assert.rejects(readFile(join(f.vault, 'wiki/concepts/bad.md')), { code: 'ENOENT' });
  assert.equal(await readFile(join(f.vault, 'wiki/log.md'), 'utf8'), logBefore);
  assert.equal(await readFile(join(f.vault, 'wiki/index.md'), 'utf8'), indexBefore);
});

test('an invalid note fails update and create before they change anything', async (t) => {
  const f = await fixture(t);
  await ok(f.options, 'wiki_write_page', { path: 'concepts/keep.md', content: PAGE });
  const pageBefore = await readFile(join(f.vault, 'wiki/concepts/keep.md'), 'utf8');
  const logBefore = await readFile(join(f.vault, 'wiki/log.md'), 'utf8');
  assert.match(
    await failed(f.options, 'wiki_update_page', {
      path: 'concepts/keep.md',
      patch: { append: '\nNo.\n' },
      logNote: 'bad\nnote',
    }),
    /E_INVALID_INPUT/
  );
  assert.match(
    await failed(f.options, 'wiki_create', { type: 'entity', name: 'Bad Note', content: 'x', logNote: 'bad\nnote' }),
    /E_INVALID_INPUT/
  );
  assert.equal(await readFile(join(f.vault, 'wiki/concepts/keep.md'), 'utf8'), pageBefore);
  assert.equal(await readFile(join(f.vault, 'wiki/log.md'), 'utf8'), logBefore);
  await assert.rejects(readFile(join(f.vault, 'wiki/entities/bad-note.md')), { code: 'ENOENT' });
});

test('dryRun with a logNote writes nothing', async (t) => {
  const f = await fixture(t);
  const logBefore = await readFile(join(f.vault, 'wiki/log.md'), 'utf8');
  const indexBefore = await readFile(join(f.vault, 'wiki/index.md'), 'utf8');
  const dry = { ...f.options, dryRun: true };
  const written = await ok(dry, 'wiki_write_page', { path: 'concepts/dry.md', content: PAGE, logNote: 'Dry run' });
  assert.equal(written.dryRun, true);
  const created = await ok(dry, 'wiki_create', { type: 'entity', name: 'Dry', content: 'x', logNote: 'Dry create' });
  assert.equal(created.dryRun, true);
  assert.equal(await readFile(join(f.vault, 'wiki/log.md'), 'utf8'), logBefore);
  assert.equal(await readFile(join(f.vault, 'wiki/index.md'), 'utf8'), indexBefore);
  await assert.rejects(readFile(join(f.vault, 'wiki/concepts/dry.md')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(f.vault, 'wiki/entities/dry.md')), { code: 'ENOENT' });
});

test('leading and trailing whitespace and newlines are trimmed before validation', async (t) => {
  const f = await fixture(t);
  await ok(f.options, 'wiki_write_page', {
    path: 'concepts/trim-newline.md',
    content: PAGE,
    logNote: '\nLeading and trailing\n',
  });
  await ok(f.options, 'wiki_write_page', {
    path: 'concepts/trim-tab.md',
    content: PAGE,
    logNote: '\tTabbed',
  });
  const log = await readFile(join(f.vault, 'wiki/log.md'), 'utf8');
  assert.equal(recordFor(log, 'write-page', 'wiki/concepts/trim-newline.md').note, 'Leading and trailing');
  assert.equal(recordFor(log, 'write-page', 'wiki/concepts/trim-tab.md').note, 'Tabbed');
});

test('the note limit is checked after trimming: 300 accepted, 301 rejected', async (t) => {
  const f = await fixture(t);
  const note = 'a'.repeat(300);
  await ok(f.options, 'wiki_write_page', { path: 'concepts/limit-300.md', content: PAGE, logNote: note });
  await ok(f.options, 'wiki_write_page', {
    path: 'concepts/limit-padded.md',
    content: PAGE,
    logNote: `  ${note}  `,
  });
  const log = await readFile(join(f.vault, 'wiki/log.md'), 'utf8');
  assert.equal(recordFor(log, 'write-page', 'wiki/concepts/limit-300.md').note, note);
  assert.equal(recordFor(log, 'write-page', 'wiki/concepts/limit-padded.md').note, note);
  assert.match(
    await failed(f.options, 'wiki_write_page', {
      path: 'concepts/limit-301.md',
      content: PAGE,
      logNote: 'a'.repeat(301),
    }),
    /E_INVALID_INPUT/
  );
  await assert.rejects(readFile(join(f.vault, 'wiki/concepts/limit-301.md')), { code: 'ENOENT' });
});

test('CLI wiki write --log-note stores the note and the wiki help lists the flag', async (t) => {
  const f = await fixture(t);
  const result = spawnSync(
    process.execPath,
    [BIN, 'wiki', 'write', 'concepts/cli.md', '--log-note', 'CLI note', '--json'],
    { env: f.cliEnv, input: PAGE, encoding: 'utf8', shell: false, timeout: 15000 }
  );
  assert.equal(result.status, 0, result.stderr);
  const log = await readFile(join(f.vault, 'wiki/log.md'), 'utf8');
  assert.equal(recordFor(log, 'write-page', 'wiki/concepts/cli.md').note, 'CLI note');
  const help = spawnSync(process.execPath, [BIN, 'wiki', 'write', '--help'], {
    env: f.cliEnv,
    encoding: 'utf8',
    shell: false,
    timeout: 15000,
  });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--log-note TEXT/u);
});

test('appendLog keeps a valid note and drops an invalid one', async (t) => {
  const f = await fixture(t);
  await appendLog(f.vault, { action: 'write-page', path: 'wiki/x.md', note: '  kept note  ' });
  await appendLog(f.vault, { action: 'write-page', path: 'wiki/x.md', note: 'bad\nnote' });
  await appendLog(f.vault, { action: 'write-page', path: 'wiki/x.md', note: 'a'.repeat(301) });
  const log = await readFile(join(f.vault, 'wiki/log.md'), 'utf8');
  const found = records(log).filter((record) => record.path === 'wiki/x.md');
  assert.deepEqual(found, [
    { action: 'write-page', path: 'wiki/x.md', note: 'kept note' },
    { action: 'write-page', path: 'wiki/x.md' },
    { action: 'write-page', path: 'wiki/x.md' },
  ]);
});
