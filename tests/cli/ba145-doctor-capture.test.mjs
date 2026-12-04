// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolvePaths } from '../../packages/core/src/index.mjs';
import { doctorResult } from '../../packages/cli/src/commands/lifecycle.mjs';
import { cleanEnv } from './clean-env.mjs';

const BIN = resolve('packages/cli/bin/brainatlas.mjs');
const WARNING = 'capture is auto: agents are told to save verified findings without asking.';

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'ba145-doctor-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const vault = join(base, 'vault');
  await mkdir(home, { recursive: true });
  await mkdir(vault, { recursive: true });
  const env = cleanEnv({
    HOME: home,
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_STATE_HOME: join(home, 'state'),
    BRAINATLAS_PLATFORM: 'linux',
    BRAINATLAS_OFFLINE: '1',
    PATH: process.env.PATH || '/usr/bin:/bin',
  });
  const paths = resolvePaths({ platform: 'linux', env });
  await mkdir(join(paths.dataDir, 'bin'), { recursive: true });
  await writeFile(join(paths.dataDir, 'bin', 'brainatlas'), '#!/bin/sh\n');
  const ok = (...args) => {
    const result = spawnSync(process.execPath, [BIN, ...args, '--json'], { env, encoding: 'utf8', shell: false });
    assert.equal(result.error, undefined, `${args.join(' ')} timed out`);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    return JSON.parse(result.stdout);
  };
  const doctorProcess = () => {
    const result = spawnSync(process.execPath, [BIN, 'doctor', '--json'], { env, encoding: 'utf8', shell: false });
    assert.equal(result.error, undefined, 'doctor --json timed out');
    return { status: result.status, json: JSON.parse(result.stdout) };
  };
  return { home, vault, env, paths, ok, doctorProcess };
}

test('doctor reports ask by default and adds no capture warning', async (t) => {
  const f = await fixture(t);
  f.ok('init', '--yes', '--vault', f.vault);
  const doctor = await doctorResult(f.paths, f.env, new Date());
  assert.equal(doctor.capture, 'ask');
  assert.ok(!doctor.warnings.includes(WARNING));
});

test('doctor reports auto and warns that agents save without asking', async (t) => {
  const f = await fixture(t);
  f.ok('init', '--yes', '--vault', f.vault);
  f.ok('config', 'set', 'capture', 'auto');
  const doctor = await doctorResult(f.paths, f.env, new Date());
  assert.equal(doctor.capture, 'auto');
  assert.ok(doctor.warnings.includes(WARNING));
});

// BA-146: the fixture never installs a release, so doctor is expected to fail on checks.release (exit 1), not on capture.
test('doctor --json as a subprocess reports capture ask, ok false and exit code 1 because no release is installed', async (t) => {
  const f = await fixture(t);
  f.ok('init', '--yes', '--vault', f.vault);
  const { status, json } = f.doctorProcess();
  assert.equal(json.capture, 'ask');
  assert.equal(json.ok, false);
  assert.equal(status, 1);
  assert.equal(json.checks.config, true);
  assert.equal(json.checks.release, false);
  assert.ok(!json.warnings.includes(WARNING));
});

test('doctor --json as a subprocess reports capture auto with the warning; the red result still comes from checks.release', async (t) => {
  const f = await fixture(t);
  f.ok('init', '--yes', '--vault', f.vault);
  f.ok('config', 'set', 'capture', 'auto');
  const { status, json } = f.doctorProcess();
  assert.equal(json.capture, 'auto');
  assert.equal(json.ok, false);
  assert.equal(status, 1);
  assert.equal(json.checks.release, false);
  assert.ok(json.warnings.includes(WARNING));
});
