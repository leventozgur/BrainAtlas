// SPDX-License-Identifier: MIT
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildRelease } from '../../release/build-release.mjs';
import { signRelease } from '../../release/sign.mjs';
import { classifyHealthCheck } from '../../packages/cli/src/commands/lifecycle.mjs';
import { cleanEnv } from './clean-env.mjs';

const CLI = resolve('packages/cli/bin/brainatlas.mjs');
const V = (n) => `0.1.0-ba133.${n}`;
const archives = {};
let shared;
let signers;

before(async () => {
  shared = await mkdtemp(join(tmpdir(), 'ba133-archives-'));
  const key = join(shared, 'release-key');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key], { env: cleanEnv(), shell: false });
  signers = join(shared, 'allowed_signers');
  await writeFile(signers, `brainatlas-release ${(await readFile(`${key}.pub`, 'utf8')).trim()}\n`);
  for (const n of [1, 2]) {
    const [archive, sums] = await buildRelease({ version: V(n), profile: 'lite', out: join(shared, `v${n}`) });
    signRelease(key, sums);
    archives[n] = archive;
  }
});

after(() => rm(shared, { recursive: true, force: true }));

async function fixture(t) {
  const work = await mkdtemp(join(tmpdir(), 'ba133-'));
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
  const installed = spawnSync(
    'sh',
    [resolve('install.sh'), '--from', archives[1], '--allowed-signers', signers, '--prefix-home', home, '--yes'],
    { cwd: resolve('.'), env, encoding: 'utf8', shell: false }
  );
  assert.equal(installed.status, 0, installed.stderr);
  const data = join(home, 'data', 'brainatlas');
  return { run, env, data, state: join(home, 'state', 'brainatlas') };
}

test('a spawn failure that is not a timeout is classified as unreadable', () => {
  const missing = classifyHealthCheck({ error: { code: 'ENOENT' }, signal: null, status: null, stdout: '' });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'unreadable');
  const timedOut = classifyHealthCheck({ error: { code: 'ETIMEDOUT' }, signal: 'SIGTERM', status: null, stdout: '' });
  assert.equal(timedOut.reason, 'timeout');
});

test('doctor --health-only skips the warning scans and reports mode health', async (t) => {
  const f = await fixture(t);
  const healthEnv = { ...f.env, BRAINATLAS_TEST_DOCTOR_SCAN_DELAY_MS: '5000' };
  const started = Date.now();
  const health = spawnSync(process.execPath, [CLI, 'doctor', '--json', '--health-only'], {
    env: healthEnv,
    encoding: 'utf8',
    shell: false,
  });
  const elapsed = Date.now() - started;
  assert.equal(health.status, 0, health.stderr);
  const report = JSON.parse(health.stdout);
  assert.equal(report.mode, 'health');
  assert.equal(report.ok, true);
  assert.deepEqual(report.warnings, []);
  assert.ok(elapsed < 4000, `health-only doctor took ${elapsed}ms`);

  const fullStarted = Date.now();
  const full = spawnSync(process.execPath, [CLI, 'doctor', '--json'], {
    env: { ...f.env, BRAINATLAS_TEST_DOCTOR_SCAN_DELAY_MS: '300' },
    encoding: 'utf8',
    shell: false,
  });
  assert.equal(full.status, 0, full.stderr);
  assert.equal(JSON.parse(full.stdout).mode, undefined);
  assert.ok(Date.now() - fullStarted >= 250);
});

test('a timed-out update health check names the timeout and records the reason', async (t) => {
  const f = await fixture(t);
  const failed = spawnSync(process.execPath, [CLI, 'update', '--from', archives[2], '--json'], {
    env: {
      ...f.env,
      BRAINATLAS_TEST_DOCTOR_HEALTH_DELAY_MS: '3000',
      BRAINATLAS_UPDATE_HEALTH_TIMEOUT_MS: '200',
    },
    encoding: 'utf8',
    shell: false,
  });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /E_DOCTOR_FAILED/);
  assert.match(failed.stderr, /health check timed out after 0\.2s/);
  assert.match(failed.stderr, new RegExp(`previous release restored and releases/${V(2)} removed`));
  assert.equal(await readlink(join(f.data, 'current')), `releases/${V(1)}`);
  const log = await readFile(join(f.state, 'errors.log'), 'utf8');
  const record = log
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .find((line) => line.operation?.startsWith('update-health:'));
  assert.equal(record.operation, 'update-health:timeout');
});

test('a failed health check keeps the failed-check names and records update-health:checks', async (t) => {
  const f = await fixture(t);
  const failed = spawnSync(process.execPath, [CLI, 'update', '--from', archives[2], '--json'], {
    env: { ...f.env, BRAINATLAS_TEST_DOCTOR_FAIL: '1' },
    encoding: 'utf8',
    shell: false,
  });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /E_DOCTOR_FAILED/);
  assert.match(failed.stderr, /failed: injected/);
  assert.equal(await readlink(join(f.data, 'current')), `releases/${V(1)}`);
  const log = await readFile(join(f.state, 'errors.log'), 'utf8');
  const record = log
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .find((line) => line.operation?.startsWith('update-health:'));
  assert.equal(record.operation, 'update-health:checks');
});
