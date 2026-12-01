// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolvePaths } from '../../packages/core/src/index.mjs';
import { cleanEnv } from './clean-env.mjs';

const BIN = resolve('packages/cli/bin/brainatlas.mjs');
const skip = process.platform === 'win32' ? 'POSIX mode bits only' : false;
const modeOf = async (file) => (await stat(file)).mode & 0o777;

test('BA-125: loose adapter backups are reported and tightened under their real path', { skip }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'ba125-'));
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
  const json = (...args) => {
    const result = spawnSync(process.execPath, [BIN, ...args, '--json'], { env, encoding: 'utf8', shell: false });
    assert.equal(result.error, undefined);
    return JSON.parse(result.stdout);
  };
  const init = spawnSync(
    process.execPath,
    [BIN, 'init', '--yes', '--vault', vault, '--agents', 'claude-code', '--json'],
    { env, encoding: 'utf8', shell: false }
  );
  assert.equal(init.status, 0, init.stderr + init.stdout);

  const manifest = JSON.parse(await readFile(paths.installManifest, 'utf8'));
  const managed = manifest.files.filter((item) => item.role === 'adapter-config').map((item) => item.path);
  const nested = join(home, '.claude', 'settings.json');
  assert.ok(managed.includes(join(await realpath(home), '.claude', 'settings.json')) || managed.includes(nested));
  const stamp = '2026-01-01T00-00-00-000Z';
  const backups = [join(home, '.claude.json'), nested].map((file) => `${file}.bak.${stamp}`);
  for (const file of backups) {
    await writeFile(file, '{}\n');
    await chmod(file, 0o644);
  }

  const report = json('doctor');
  const reported = report.permissions.map((finding) => finding.path).filter((path) => path.includes('.bak.'));
  assert.equal(reported.length, backups.length);
  for (const path of reported) {
    const real = join(home, path.replace(/^~\//, ''));
    assert.ok(backups.includes(real), `${path} is not a real backup path`);
    assert.equal((await stat(real)).isFile(), true);
  }
  assert.ok(reported.includes(`~/.claude/settings.json.bak.${stamp}`));

  const applied = json('standard', 'migrate', '--apply');
  assert.equal(applied.error, undefined);
  for (const file of backups) assert.equal(await modeOf(file), 0o600);
  assert.deepEqual(json('doctor').permissions, []);
});
