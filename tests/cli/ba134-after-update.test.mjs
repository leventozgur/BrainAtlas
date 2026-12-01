// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defaultConfig, resolvePaths } from '../../packages/core/src/index.mjs';
import { registerServer } from '../../packages/core/src/servers/index.mjs';
import { buildRelease } from '../../release/build-release.mjs';
import { signRelease } from '../../release/sign.mjs';
import { cleanEnv } from './clean-env.mjs';

const BIN = resolve('packages/cli/bin/brainatlas.mjs');
const V1 = '0.1.0-ba134.1';
const V2 = '0.1.0-ba134.2';

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'ba134-'));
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
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8', shell: false });
  const init = run('init', '--yes', '--vault', vault, '--agents', 'claude-code', '--json');
  assert.equal(init.status, 0, init.stderr + init.stdout);
  const json = (...args) => {
    const result = run(...args, '--json');
    return { result, value: JSON.parse(result.stdout) };
  };
  return { base, home, vault, env, paths, run, json };
}

const modeOf = async (file) => (await stat(file)).mode & 0o777;
const skip = process.platform === 'win32' ? 'POSIX mode bits only' : false;

test('standard migrate --safe tightens loose paths without writing a report or planning', { skip }, async (t) => {
  const f = await fixture(t);
  const loose = join(f.paths.stateDir, 'loose.txt');
  await chmod(f.paths.stateDir, 0o755);
  await writeFile(loose, 'x');
  await chmod(loose, 0o644);
  const migrations = join(f.vault, '.brainatlas', 'migrations');
  const before = await readdir(join(f.vault, '.brainatlas')).catch(() => []);

  const safe = f.json('standard', 'migrate', '--safe');
  assert.equal(safe.result.status, 0, safe.result.stderr);
  assert.equal(safe.value.action, 'standard-migrate');
  assert.equal(safe.value.mode, 'safe');
  assert.ok(safe.value.tightened >= 1);
  assert.deepEqual(safe.value.warnings, []);
  assert.equal(await modeOf(f.paths.stateDir), 0o700);
  assert.equal(await modeOf(loose), 0o600);
  assert.deepEqual(await readdir(join(f.vault, '.brainatlas')).catch(() => []), before);
  assert.equal(await stat(migrations).catch(() => null), null);

  f.run('config', 'set', 'readOnly', 'true', '--json');
  const readOnly = f.json('standard', 'migrate', '--safe');
  assert.equal(readOnly.result.status, 0, readOnly.result.stderr);
  assert.equal(readOnly.value.mode, 'safe');

  for (const extra of ['--apply', '--plan', '--force', '--prune-backups']) {
    const refused = f.run('standard', 'migrate', '--safe', extra);
    assert.notEqual(refused.status, 0, extra);
    assert.match(refused.stderr + refused.stdout, /E_ARGUMENT/, extra);
  }
});

test('update plans and applies the safe migrate step and reports it', async (t) => {
  const f = await fixture(t);
  const key = join(f.base, 'release-key');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key], { env: cleanEnv(), shell: false });
  const signers = join(f.base, 'allowed_signers');
  await writeFile(signers, `brainatlas-release ${(await readFile(`${key}.pub`, 'utf8')).trim()}\n`);
  const archives = {};
  for (const version of [V1, V2]) {
    const [archive, sums] = await buildRelease({ version, profile: 'lite', out: join(f.base, version) });
    signRelease(key, sums);
    archives[version] = archive;
  }
  const env = { ...f.env, BRAINATLAS_ALLOWED_SIGNERS: signers };
  const installed = spawnSync(
    'sh',
    [resolve('install.sh'), '--from', archives[V1], '--allowed-signers', signers, '--prefix-home', f.home, '--yes'],
    { cwd: resolve('.'), env, encoding: 'utf8', shell: false }
  );
  assert.equal(installed.status, 0, installed.stderr);
  const paths = resolvePaths({ platform: 'linux', env });
  const config = defaultConfig('lite');
  config.vault.path = f.vault;
  config.agents = [];
  await mkdir(join(f.home, 'config', 'brainatlas'), { recursive: true });
  await writeFile(paths.configFile, `${JSON.stringify(config, null, 2)}\n`);
  const cli = join(paths.currentDir, 'packages', 'cli', 'bin', 'brainatlas.mjs');
  const run = (...args) =>
    spawnSync(process.execPath, [cli, ...args, '--json'], { env, encoding: 'utf8', shell: false });

  const planned = run('update', '--from', archives[V2], '--plan');
  assert.equal(planned.status, 0, planned.stderr);
  const plan = JSON.parse(planned.stdout);
  assert.equal(plan.safeMigrate, true);
  assert.equal(plan.migrated, undefined);
  assert.equal(plan.adapters, undefined);

  const loose = join(paths.stateDir, 'loose.txt');
  await chmod(paths.stateDir, 0o755);
  await writeFile(loose, 'x');
  await chmod(loose, 0o644);
  const updated = run('update', '--from', archives[V2]);
  assert.equal(updated.status, 0, updated.stderr);
  const result = JSON.parse(updated.stdout);
  assert.equal(result.migrated.error, undefined);
  assert.ok(result.migrated.tightened >= 1);
  assert.ok(!(result.warnings ?? []).some((warning) => warning.startsWith('safe-migrate:')));
  assert.equal(await modeOf(loose), 0o600);
  assert.equal(await modeOf(paths.stateDir), 0o700);
});

test('hooks announce the update when an older MCP server is still live', async (t) => {
  const f = await fixture(t);
  await mkdir(join(f.paths.releasesDir, V2), { recursive: true });
  await symlink(`releases/${V2}`, f.paths.currentDir);
  const runHook = (event, input) =>
    spawnSync(process.execPath, [BIN, 'hook', 'claude', event], {
      env: f.env,
      encoding: 'utf8',
      shell: false,
      input: JSON.stringify(input),
    });
  const baseline = runHook('session-start', { session_id: 'before' });
  assert.equal(baseline.status, 0, baseline.stderr);
  const server = registerServer({ stateDir: f.paths.stateDir, release: V1 });
  t.after(() => server.remove());
  const start = runHook('session-start', { session_id: 'stale-start' });
  assert.equal(start.status, 0, start.stderr);
  const startContext = JSON.parse(start.stdout).hookSpecificOutput.additionalContext;
  assert.ok(startContext.startsWith(`BrainAtlas was updated to ${V2}.`), startContext);
  assert.match(startContext, /close and reopen this agent window/);
  const prompt = runHook('prompt', { session_id: 'stale-prompt', prompt: 'zebrafish aquarium' });
  assert.equal(prompt.status, 0, prompt.stderr);
  const promptContext = JSON.parse(prompt.stdout).hookSpecificOutput.additionalContext;
  assert.ok(promptContext.startsWith(`BrainAtlas was updated to ${V2}.`), promptContext);
  server.remove();
  const after = runHook('session-start', { session_id: 'after' });
  assert.equal(after.status, 0, after.stderr);
  assert.equal(after.stdout, baseline.stdout);
});
