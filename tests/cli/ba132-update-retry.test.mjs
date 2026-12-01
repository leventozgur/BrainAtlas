// SPDX-License-Identifier: MIT
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildRelease } from '../../release/build-release.mjs';
import { signRelease } from '../../release/sign.mjs';
import { cleanEnv } from './clean-env.mjs';

const CLI = resolve('packages/cli/bin/brainatlas.mjs');
const V = (n) => `0.1.0-ba132.${n}`;
const ownStart = () => new Date(Date.now() - process.uptime() * 1000 + 1000).toISOString();
const archives = {};
let shared;
let signers;

before(async () => {
  shared = await mkdtemp(join(tmpdir(), 'ba132-archives-'));
  const key = join(shared, 'release-key');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key], { env: cleanEnv(), shell: false });
  signers = join(shared, 'allowed_signers');
  await writeFile(signers, `brainatlas-release ${(await readFile(`${key}.pub`, 'utf8')).trim()}\n`);
  for (const n of [1, 2, 3]) {
    const [archive, sums] = await buildRelease({ version: V(n), profile: 'lite', out: join(shared, `v${n}`) });
    signRelease(key, sums);
    archives[n] = archive;
  }
});

after(() => rm(shared, { recursive: true, force: true }));

async function fixture(t) {
  const work = await mkdtemp(join(tmpdir(), 'ba132-'));
  t.after(() => rm(work, { recursive: true, force: true }));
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
  const data = join(home, 'data', 'brainatlas');
  const releases = join(data, 'releases');
  const state = join(home, 'state', 'brainatlas');
  const update = (n) => json('update', '--from', archives[n]);
  const folders = async () => (await readdir(releases)).sort();
  return { run, json, update, folders, releases, data, state, env };
}

test('a failed update removes the new release so the next update is not E_RELEASE_EXISTS', async (t) => {
  const f = await fixture(t);
  const failed = spawnSync(process.execPath, [CLI, 'update', '--from', archives[2], '--json'], {
    env: { ...f.env, BRAINATLAS_TEST_DOCTOR_FAIL: '1' },
    encoding: 'utf8',
    shell: false,
  });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /E_DOCTOR_FAILED/);
  assert.match(failed.stderr, /failed: injected/);
  assert.match(failed.stderr, new RegExp(`previous release restored and releases/${V(2)} removed`));
  assert.match(failed.stderr, /Run `brainatlas doctor` for details, then run the same update again\./);
  assert.deepEqual(await f.folders(), [V(1)]);
  assert.equal(await readlink(join(f.data, 'current')), `releases/${V(1)}`);
  const retried = f.update(2);
  assert.equal(retried.version, V(2));
  assert.equal(await readlink(join(f.data, 'current')), `releases/${V(2)}`);
});

test('an orphan release folder is kept during --plan and replaced with a warning on update', async (t) => {
  const f = await fixture(t);
  const orphan = join(f.releases, V(2));
  await mkdir(orphan);
  await writeFile(join(orphan, 'leftover.txt'), 'x');
  const plan = f.json('update', '--from', archives[2], '--plan');
  assert.equal(plan.replacesOrphan, true);
  assert.equal(await readFile(join(orphan, 'leftover.txt'), 'utf8'), 'x');
  const updated = f.update(2);
  assert.ok(
    updated.warnings.includes(`release-orphan-replaced: releases/${V(2)} from an earlier failed update was replaced.`)
  );
  await assert.rejects(lstat(join(orphan, 'leftover.txt')), { code: 'ENOENT' });
  assert.equal(await readlink(join(f.data, 'current')), `releases/${V(2)}`);
});

test('E_RELEASE_EXISTS still protects current, the rollback target and symlinked folders', async (t) => {
  const f = await fixture(t);
  const current = f.run('update', '--from', archives[1], '--json');
  assert.equal(current.status, 1);
  assert.match(current.stderr, /E_RELEASE_EXISTS/);
  assert.match(current.stderr, /current/);
  f.update(2);
  const rollbackTarget = f.run('update', '--from', archives[1], '--json');
  assert.equal(rollbackTarget.status, 1);
  assert.match(rollbackTarget.stderr, /E_RELEASE_EXISTS/);
  assert.match(rollbackTarget.stderr, /rollback target/);
  const outside = join(f.data, '..', 'outside');
  await mkdir(outside);
  await symlink(outside, join(f.releases, V(3)));
  const linked = f.run('update', '--from', archives[3], '--json');
  assert.equal(linked.status, 1);
  assert.match(linked.stderr, /E_RELEASE_EXISTS/);
  assert.equal(await readlink(join(f.releases, V(3))), outside);
});

test('a failed update keeps the new release folder while a running agent uses it', async (t) => {
  const f = await fixture(t);
  await mkdir(join(f.state, 'servers'), { recursive: true });
  await writeFile(
    join(f.state, 'servers', `${process.pid}.json`),
    JSON.stringify({ pid: process.pid, version: V(2), release: V(2), startedAt: ownStart() })
  );
  const failed = spawnSync(process.execPath, [CLI, 'update', '--from', archives[2], '--json'], {
    env: { ...f.env, BRAINATLAS_TEST_DOCTOR_FAIL: '1' },
    encoding: 'utf8',
    shell: false,
  });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /E_DOCTOR_FAILED/);
  assert.match(
    failed.stderr,
    new RegExp(
      `releases/${V(2)} is in use by a running agent and was kept; restart your agents and run the same update again\\.`
    )
  );
  assert.deepEqual(await f.folders(), [V(1), V(2)]);
  assert.equal(await readlink(join(f.data, 'current')), `releases/${V(1)}`);
});

test('a running agent reporting the version or an unknown release blocks replacement', async (t) => {
  const f = await fixture(t);
  await mkdir(join(f.state, 'servers'), { recursive: true });
  const serverFile = join(f.state, 'servers', `${process.pid}.json`);
  await mkdir(join(f.releases, V(2)));
  await writeFile(
    serverFile,
    JSON.stringify({ pid: process.pid, version: V(2), release: V(2), startedAt: ownStart() })
  );
  const blocked = f.run('update', '--from', archives[2], '--json');
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /E_RELEASE_EXISTS/);
  assert.match(blocked.stderr, /in use by a running agent; restart your agents and update again/);
  await writeFile(
    serverFile,
    JSON.stringify({ pid: process.pid, version: V(1), release: null, startedAt: ownStart() })
  );
  const unknown = f.run('update', '--from', archives[2], '--json');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /E_RELEASE_EXISTS/);
  assert.match(unknown.stderr, /in use by a running agent/);
});
