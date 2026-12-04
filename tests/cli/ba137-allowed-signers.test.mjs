// SPDX-License-Identifier: MIT
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildRelease } from '../../release/build-release.mjs';
import { signRelease } from '../../release/sign.mjs';
import { cleanEnv } from './clean-env.mjs';

const CLI = resolve('packages/cli/bin/brainatlas.mjs');
const V = (n) => `0.1.0-ba137.${n}`;
const archives = {};
let shared;
let signers;

before(async () => {
  shared = await mkdtemp(join(tmpdir(), 'ba137-archives-'));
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
  const work = await mkdtemp(join(tmpdir(), 'ba137-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const home = join(work, 'home');
  await mkdir(home);
  const base = {
    HOME: home,
    XDG_DATA_HOME: join(home, 'data'),
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_STATE_HOME: join(home, 'state'),
    BRAINATLAS_PLATFORM: 'linux',
    BRAINATLAS_OFFLINE: '1',
  };
  const installEnv = cleanEnv({ ...base, BRAINATLAS_ALLOWED_SIGNERS: signers });
  const installed = spawnSync(
    'sh',
    [resolve('install.sh'), '--from', archives[1], '--allowed-signers', signers, '--prefix-home', home, '--yes'],
    { cwd: resolve('.'), env: installEnv, encoding: 'utf8', shell: false }
  );
  assert.equal(installed.status, 0, installed.stderr);
  const data = join(home, 'data', 'brainatlas');
  const current = join(data, 'current');
  await rm(join(data, 'releases', V(1), 'release', 'allowed_signers'), { force: true });
  const env = cleanEnv(base);
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8', shell: false });
  return { run, current };
}

test('update uses --allowed-signers when the installed signer file is gone', async (t) => {
  const f = await fixture(t);
  const updated = f.run('update', '--from', archives[2], '--allowed-signers', signers, '--json');
  assert.equal(updated.status, 0, updated.stderr);
  assert.equal(JSON.parse(updated.stdout).version, V(2));
  assert.equal(await readlink(f.current), `releases/${V(2)}`);
});

test('update --check --from uses --allowed-signers without the environment variable', async (t) => {
  const f = await fixture(t);
  const checked = f.run('update', '--check', '--from', archives[2], '--allowed-signers', signers, '--json');
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(JSON.parse(checked.stdout).status, 'available');
  assert.equal(await readlink(f.current), `releases/${V(1)}`);
});

test('update rejects a missing --allowed-signers file before installing', async (t) => {
  const f = await fixture(t);
  const rejected = f.run('update', '--from', archives[2], '--allowed-signers', join(shared, 'missing-signers'));
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /^E_ARGUMENT: allowed-signers file not found\.$/m);
  assert.equal(await readlink(f.current), `releases/${V(1)}`);
});

test('update rejects unknown options before installing', async (t) => {
  const f = await fixture(t);
  const rejected = f.run('update', '--from', archives[2], '--allowed-signers', signers, '--bogus');
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /^E_ARGUMENT: Unknown option --bogus for update\.$/m);
  assert.equal(await readlink(f.current), `releases/${V(1)}`);
});

test('update reports a missing --allowed-signers value', async (t) => {
  const f = await fixture(t);
  const rejected = f.run('update', '--from', archives[2], '--allowed-signers');
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /^E_ARGUMENT: Missing value for --allowed-signers\.$/m);
});

test('update --plan uses --allowed-signers and changes nothing', async (t) => {
  const f = await fixture(t);
  const planned = f.run('update', '--from', archives[2], '--allowed-signers', signers, '--plan', '--json');
  assert.equal(planned.status, 0, planned.stderr);
  assert.equal(await readlink(f.current), `releases/${V(1)}`);
});
