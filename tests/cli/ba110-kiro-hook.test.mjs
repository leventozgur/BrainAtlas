// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cleanEnv } from './clean-env.mjs';

const BIN = resolve('packages/cli/bin/brainatlas.mjs');
const skip = process.platform === 'win32';

async function doctor(t, kiroVersionOutput) {
  const base = await mkdtemp(join(tmpdir(), 'ba110-doctor-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const vault = join(base, 'vault');
  const bin = join(base, 'bin');
  await mkdir(home, { recursive: true });
  await mkdir(vault, { recursive: true });
  await mkdir(bin, { recursive: true });
  if (kiroVersionOutput !== null) {
    await writeFile(join(bin, 'kiro-cli'), `#!/bin/sh\necho '${kiroVersionOutput}'\n`);
    await chmod(join(bin, 'kiro-cli'), 0o755);
  }
  const env = cleanEnv({
    HOME: home,
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_STATE_HOME: join(home, 'state'),
    BRAINATLAS_PLATFORM: 'linux',
    BRAINATLAS_OFFLINE: '1',
    PATH: `${bin}:${process.env.PATH || '/usr/bin:/bin'}`,
  });
  const run = (...args) =>
    spawnSync(process.execPath, [BIN, ...args, '--json'], { env, encoding: 'utf8', shell: false });
  const init = run('init', '--yes', '--vault', vault, '--agents', 'kiro');
  assert.equal(init.status, 0, init.stderr + init.stdout);
  return JSON.parse(run('doctor').stdout);
}

test('doctor reports kiro-hook-unsupported on kiro-cli 2.x', { skip }, async (t) => {
  const baseline = await doctor(t, 'kiro-cli 3.0.1');
  const report = await doctor(t, 'kiro-cli 2.4.0');
  assert.equal(report.hookLimitations.length, 1);
  const [finding] = report.hookLimitations;
  assert.equal(finding.code, 'kiro-hook-unsupported');
  assert.equal(finding.version, '2.4.0');
  const warning = report.warnings.find((item) => item.startsWith('kiro-hook-unsupported:'));
  assert.match(warning, /not supported on kiro-cli 2\.4\.0/);
  assert.match(warning, /MCP tools still work/);
  assert.equal(report.ok, baseline.ok);
});

test('doctor reports kiro-hook-unsupported when the kiro-cli version is unknown', { skip }, async (t) => {
  for (const output of [null, 'nonsense']) {
    const report = await doctor(t, output);
    assert.equal(report.hookLimitations[0]?.code, 'kiro-hook-unsupported');
    assert.equal(report.hookLimitations[0].version, null);
    assert.ok(report.warnings.some((item) => /version unknown/.test(item)));
  }
});

test('doctor does not report kiro-hook-unsupported on kiro-cli 3.x', { skip }, async (t) => {
  const report = await doctor(t, 'kiro-cli 3.1.0');
  assert.deepEqual(report.hookLimitations, []);
  assert.ok(!report.warnings.some((item) => item.startsWith('kiro-hook-unsupported')));
});
