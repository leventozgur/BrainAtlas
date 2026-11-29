// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolvePaths, vaultStateDir } from '../../packages/core/src/paths/index.mjs';
import { defaultConfig } from '../../packages/core/src/config/index.mjs';
import { fileURLToPath } from 'node:url';
import { makeInstall, runCli } from '../helpers/ba108-release.mjs';

const REGISTER = fileURLToPath(new URL('../helpers/rc23-throw-register.mjs', import.meta.url));

async function broken(t, withVaultState = false) {
  const install = await makeInstall(t);
  const config = defaultConfig('lite');
  config.vault.path = install.vault;
  config.readOnly = false;
  const configDir = join(install.base, 'xdg-config', 'brainatlas');
  await mkdir(configDir, { recursive: true });
  await writeFile(join(configDir, 'config.json'), JSON.stringify(config));
  if (withVaultState) {
    const paths = resolvePaths({ platform: 'linux', env: install.env });
    install.vaultState = vaultStateDir(paths, install.vault);
    await mkdir(install.vaultState, { recursive: true });
  }
  return install;
}

const failing = (install) => runCli(install, ['doctor'], { env: { NODE_OPTIONS: `--import=${REGISTER}` } });

test('the CLI error handler logs to the configured vault state directory', async (t) => {
  const install = await broken(t, true);
  const result = await failing(install);
  assert.equal(result.status, 1, result.stderr + result.stdout);
  assert.match(await readFile(join(install.vaultState, 'errors.log'), 'utf8'), /"surface":"cli"/u);
  assert.ok(!(await readdir(install.stateDir)).includes('errors.log'));
});

test('the CLI error handler never recreates a missing stateDir', async (t) => {
  const install = await broken(t);
  const result = await failing(install);
  assert.equal(result.status, 1, result.stderr + result.stdout);
  await assert.rejects(readdir(install.stateDir), { code: 'ENOENT' });
  await mkdir(install.stateDir, { recursive: true });
  await failing(install);
  assert.match(await readFile(join(install.stateDir, 'errors.log'), 'utf8'), /"surface":"cli"/u);
});

test('an unreadable config falls back to the default stateDir without throwing', async (t) => {
  const install = await broken(t);
  await writeFile(join(install.base, 'xdg-config', 'brainatlas', 'config.json'), '{not json');
  await mkdir(install.stateDir, { recursive: true });
  const result = await failing(install);
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stderr, /SyntaxError|at /u);
});
