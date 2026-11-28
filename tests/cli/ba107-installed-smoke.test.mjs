// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './clean-env.mjs';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));

test(
  'BA-107: the installed-package smoke script installs a freshly built full and lite release and passes every step',
  { timeout: 120_000 },
  async (t) => {
    const temp = await mkdtemp(join(tmpdir(), 'ba107-'));
    t.after(() => rm(temp, { recursive: true, force: true }));
    const output = join(temp, 'out');
    await mkdir(output);
    const env = cleanEnv({ HOME: join(temp, 'home'), TMPDIR: temp, PATH: process.env.PATH || '/usr/bin:/bin' });
    const version = '0.1.0-ba107.1';
    const spawn = (args) => spawnSync(process.execPath, args, { cwd: temp, env, encoding: 'utf8', shell: false });
    const build = spawn([join(root, 'release/build-release.mjs'), '--version', version, '--out', output]);
    assert.equal(build.status, 0, build.stderr);
    const smoke = spawn([join(root, 'scripts/installed-smoke.mjs'), '--dir', output, '--version', version]);
    assert.equal(smoke.status, 0, smoke.stdout + smoke.stderr);
    assert.match(smoke.stdout, /^PASS full install /m);
    assert.match(smoke.stdout, /^PASS lite install /m);
    assert.match(smoke.stdout, /^PASS lite wiki create entity$/m);
    assert.match(smoke.stdout, /^PASS lite doctor$/m);
    assert.match(smoke.stdout, /^PASS installed smoke: 30\/30 steps/m);
    assert.doesNotMatch(smoke.stdout, /^FAIL/m);
  }
);

test('BA-107: the smoke script rejects missing arguments and an empty release folder', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'ba107-args-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const script = join(root, 'scripts/installed-smoke.mjs');
  const usage = spawnSync(process.execPath, [script], { encoding: 'utf8', shell: false });
  assert.equal(usage.status, 2);
  const empty = spawnSync(process.execPath, [script, '--dir', temp, '--version', '0.0.0-none'], {
    encoding: 'utf8',
    shell: false,
  });
  assert.equal(empty.status, 1);
});
