// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readdir, rm, stat, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { commandNames } from '../../packages/cli/src/index.mjs';
import { cleanEnv } from './clean-env.mjs';

const BIN = resolve('packages/cli/bin/brainatlas.mjs');

async function sandbox(t) {
  const base = await mkdtemp(join(tmpdir(), 'ba124-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  await mkdir(home, { recursive: true });
  const env = cleanEnv({
    HOME: home,
    XDG_CONFIG_HOME: join(home, 'xdg-config'),
    XDG_STATE_HOME: join(home, 'xdg-state'),
  });
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env, input: '' });
  return { home, run };
}

async function walk(dir) {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    found.push(path);
    if (entry.isDirectory()) found.push(...(await walk(path)));
  }
  return found;
}

const forms = [
  ...commandNames.filter((name) => name !== 'help').map((name) => [name]),
  ['wiki', 'create'],
  ['plan', 'add'],
  ['agent', 'set'],
  ['standard', 'migrate'],
];

for (const form of forms) {
  for (const flag of ['--help', '-h']) {
    test(`brainatlas ${form.join(' ')} ${flag} prints help and writes nothing`, async (t) => {
      const { home, run } = await sandbox(t);
      const result = run(...form, flag);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, new RegExp(`brainatlas ${form[0]}`, 'u'));
      assert.equal(result.stdout, run('help', form[0]).stdout);
      assert.deepEqual(await walk(home), []);
    });
  }
}

test('init --help leaves an existing config untouched', async (t) => {
  const { home, run } = await sandbox(t);
  const dirs = [
    join(home, 'Library', 'Application Support', 'BrainAtlas'),
    join(home, 'xdg-config', 'brainatlas'),
    join(home, '.config', 'brainatlas'),
  ];
  const files = [];
  for (const d of dirs) {
    await mkdir(d, { recursive: true });
    const file = join(d, 'config.json');
    await writeFile(file, '{"profile":"lite"}\n');
    files.push(file);
  }
  const snapshot = () => Promise.all(files.map(async (f) => [await readFile(f), (await stat(f)).mtimeMs]));
  const before = await snapshot();
  await new Promise((r) => setTimeout(r, 20));
  const result = run('init', '--help');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(await snapshot(), before);
  assert.equal((await walk(home)).filter((p) => p.endsWith('.json')).length, files.length);
});

test('a literal -- ends the search for the help flag', async (t) => {
  const { run } = await sandbox(t);
  const result = run('wiki', 'query', '--', '--help');
  assert.notEqual(result.stdout, run('help', 'wiki').stdout);
});
