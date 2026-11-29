// SPDX-License-Identifier: MIT
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildRelease } from '../../release/build-release.mjs';
import { signRelease } from '../../release/sign.mjs';
import { cleanEnv } from './clean-env.mjs';

const CLI = resolve('packages/cli/bin/brainatlas.mjs');
const V = (n) => `0.1.0-ba114.${n}`;
const ownStart = () => new Date(Date.now() - process.uptime() * 1000 + 1000).toISOString();
const archives = {};
let shared;
let signers;

before(async () => {
  shared = await mkdtemp(join(tmpdir(), 'ba114-archives-'));
  const key = join(shared, 'release-key');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key], { env: cleanEnv(), shell: false });
  signers = join(shared, 'allowed_signers');
  await writeFile(signers, `brainatlas-release ${(await readFile(`${key}.pub`, 'utf8')).trim()}\n`);
  for (const n of [1, 2, 3, 4]) {
    const [archive, sums] = await buildRelease({ version: V(n), profile: 'lite', out: join(shared, `v${n}`) });
    signRelease(key, sums);
    archives[n] = archive;
  }
});

after(() => rm(shared, { recursive: true, force: true }));

async function fixture(t) {
  const work = await mkdtemp(join(tmpdir(), 'ba114-'));
  t.after(async () => {
    await chmod(join(work, 'home', 'data', 'brainatlas', 'releases', V(1), 'locked'), 0o700).catch(() => {});
    await rm(work, { recursive: true, force: true });
  });
  const home = join(work, 'home');
  await mkdir(home);
  const env = cleanEnv({
    HOME: home,
    XDG_DATA_HOME: join(home, 'data'),
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_STATE_HOME: join(home, 'state'),
    BRAINATLAS_PLATFORM: 'linux',
    BRAINATLAS_OFFLINE: '1',
    BRAINATLAS_ALLOWED_SIGNERS: signers,
  });
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8', shell: false });
  const json = (...args) => {
    const result = run(...args, '--json');
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const installed = spawnSync(
    'sh',
    [resolve('install.sh'), '--from', archives[1], '--allowed-signers', signers, '--prefix-home', home, '--yes'],
    { cwd: resolve('.'), env, encoding: 'utf8', shell: false }
  );
  assert.equal(installed.status, 0, installed.stderr);
  const initialized = run('init', '--yes', '--vault', join(work, 'vault'), '--agents', 'claude-code', '--json');
  assert.equal(initialized.status, 0, initialized.stderr);
  const data = join(home, 'data', 'brainatlas');
  const releases = join(data, 'releases');
  const state = join(home, 'state', 'brainatlas');
  const update = (n) => json('update', '--from', archives[n]);
  const folders = async () => (await readdir(releases)).sort();
  return { run, json, update, folders, releases, data, state, env };
}

test('after three updates two releases remain, rollback works and a pruned version is not installed', async (t) => {
  const f = await fixture(t);
  assert.deepEqual(f.update(2).prunedReleases, []);
  const third = f.update(3);
  assert.deepEqual(third.prunedReleases, [V(1)]);
  assert.deepEqual(third.keptInUse, []);
  assert.deepEqual(await f.folders(), [V(2), V(3)]);
  assert.equal(await readlink(join(f.data, 'current')), `releases/${V(3)}`);
  const missing = f.run('rollback', '--to', V(1), '--json');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /E_RELEASE_MISSING/);
  assert.equal(f.json('rollback').to, `releases/${V(2)}`);
  assert.equal(await readlink(join(f.data, 'current')), `releases/${V(2)}`);
  assert.equal(f.json('rollback', '--to', V(3)).to, `releases/${V(3)}`);
});

test('update --plan lists what would be pruned without deleting', async (t) => {
  const f = await fixture(t);
  f.update(2);
  const plan = f.json('update', '--from', archives[3], '--plan');
  assert.deepEqual(plan.prunedReleases, [V(1)]);
  assert.deepEqual(await f.folders(), [V(1), V(2)]);
});

test('the current release and the rollback target are never pruned even when older', async (t) => {
  const f = await fixture(t);
  f.update(2);
  f.json('rollback');
  const third = f.update(3);
  assert.equal(await readFile(join(f.state, 'previous-release'), 'utf8'), `releases/${V(1)}\n`);
  assert.deepEqual(third.prunedReleases, []);
  assert.deepEqual(await f.folders(), [V(1), V(2), V(3)]);
  assert.equal(f.json('rollback').to, `releases/${V(1)}`);
});

test('a release used by a live server is kept and reported', async (t) => {
  const f = await fixture(t);
  await mkdir(join(f.state, 'servers'), { recursive: true });
  await writeFile(
    join(f.state, 'servers', `${process.pid}.json`),
    JSON.stringify({ pid: process.pid, version: V(1), release: V(1), startedAt: ownStart() })
  );
  f.update(2);
  const third = f.update(3);
  assert.deepEqual(third.prunedReleases, []);
  assert.deepEqual(third.keptInUse, [V(1)]);
  assert.deepEqual(await f.folders(), [V(1), V(2), V(3)]);
});

test('keepReleases 0 prunes nothing', async (t) => {
  const f = await fixture(t);
  assert.equal(f.run('config', 'set', 'keepReleases', '0').status, 0);
  f.update(2);
  f.update(3);
  assert.deepEqual(f.update(4).prunedReleases, []);
  assert.deepEqual(await f.folders(), [V(1), V(2), V(3), V(4)]);
});

test('config set rejects invalid keepReleases values and accepts 0, 2 and larger', async (t) => {
  const f = await fixture(t);
  for (const value of ['1', '-1', 'x', '2.5']) {
    const result = f.run('config', 'set', 'keepReleases', value);
    assert.equal(result.status, 1, `${value}: ${result.stdout}`);
    assert.match(result.stderr, /E_CONFIG_INVALID/);
  }
  for (const value of ['0', '2', '5']) {
    assert.equal(f.run('config', 'set', 'keepReleases', value).status, 0);
    assert.equal(f.json('config', 'get', 'keepReleases'), Number(value));
  }
});

test('symlinks and non-version entries under releases are left alone', async (t) => {
  const f = await fixture(t);
  const outside = join(f.data, '..', 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'keep.txt'), 'x');
  await symlink(outside, join(f.releases, '0.0.1-link'));
  await mkdir(join(f.releases, 'not a version'));
  await mkdir(join(f.releases, '.staging-old'));
  await writeFile(join(f.releases, 'notes.txt'), 'x');
  f.update(2);
  const third = f.update(3);
  assert.deepEqual(third.prunedReleases, [V(1)]);
  assert.deepEqual(await f.folders(), ['.staging-old', '0.0.1-link', V(2), V(3), 'not a version', 'notes.txt']);
  assert.equal(await readFile(join(outside, 'keep.txt'), 'utf8'), 'x');
});

test('a removal failure is a warning and the update still succeeds', async (t) => {
  if (process.getuid?.() === 0) return t.skip('root ignores directory permissions');
  const f = await fixture(t);
  const locked = join(f.releases, V(1), 'locked');
  await mkdir(locked);
  await writeFile(join(locked, 'file'), 'x');
  await chmod(locked, 0o500);
  f.update(2);
  const third = f.update(3);
  assert.deepEqual(third.prunedReleases, []);
  assert.ok(third.warnings.some((item) => item.startsWith('release-prune:') && item.includes(V(1))));
  assert.equal(await readlink(join(f.data, 'current')), `releases/${V(3)}`);
});

test('doctor warns with release-accumulation only above keepReleases + 1 and never changes ok', async (t) => {
  const f = await fixture(t);
  const before = f.json('doctor');
  assert.ok(!before.warnings.some((item) => item.startsWith('release-accumulation')));
  for (const name of ['0.0.1-a', '0.0.1-b', '0.0.1-c']) await mkdir(join(f.releases, name));
  const after = f.json('doctor');
  const warning = after.warnings.find((item) => item.startsWith('release-accumulation:'));
  assert.match(warning, /4 release folders/);
  assert.match(warning, /next update prunes/);
  assert.equal(after.ok, before.ok);
  assert.equal(f.run('config', 'set', 'keepReleases', '0').status, 0);
  assert.ok(!f.json('doctor').warnings.some((item) => item.startsWith('release-accumulation')));
});

test('rc23 review: a live server without a release value skips pruning with a warning, also in the plan', async (t) => {
  const f = await fixture(t);
  await mkdir(join(f.state, 'servers'), { recursive: true });
  await writeFile(
    join(f.state, 'servers', `${process.pid}.json`),
    JSON.stringify({ pid: process.pid, version: V(1), release: null, startedAt: ownStart() })
  );
  f.update(2);
  const plan = f.json('update', '--from', archives[3], '--plan');
  assert.deepEqual(plan.prunedReleases, []);
  assert.ok(plan.warnings.some((item) => item.startsWith('release-prune-skipped-unknown-server')));
  const third = f.update(3);
  assert.deepEqual(third.prunedReleases, []);
  assert.ok(third.warnings.some((item) => item.startsWith('release-prune-skipped-unknown-server')));
  assert.deepEqual(await f.folders(), [V(1), V(2), V(3)]);
});

test('rc23 review: releases are ordered by version, not by folder creation time', async (t) => {
  const f = await fixture(t);
  assert.equal(f.run('config', 'set', 'keepReleases', '3').status, 0);
  await mkdir(join(f.releases, '0.0.1-rc.10'));
  await new Promise((done) => setTimeout(done, 30));
  await mkdir(join(f.releases, '0.0.1-rc.2'));
  const plan = f.json('update', '--from', archives[2], '--plan');
  assert.deepEqual(plan.prunedReleases, ['0.0.1-rc.2']);
});
