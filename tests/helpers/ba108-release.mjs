// SPDX-License-Identifier: MIT
import { cp, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defaultConfig } from '../../packages/core/src/config/index.mjs';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export async function makeInstall(t, { removeTemplates = [], files = {} } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'ba108-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const release = join(base, 'rel');
  const home = join(base, 'home');
  const vault = join(base, 'vault');
  await mkdir(release);
  await mkdir(home);
  await mkdir(join(vault, 'wiki'), { recursive: true });
  await mkdir(join(vault, 'planning'), { recursive: true });
  for (const name of ['packages', 'package.json', 'templates'])
    await cp(join(repoRoot, name), join(release, name), { recursive: true });
  await symlink(join(repoRoot, 'node_modules'), join(release, 'node_modules'));
  for (const rel of removeTemplates) await rm(join(release, 'templates', rel));
  await writeFile(join(vault, 'wiki', 'log.md'), '# Log\n');
  await writeFile(join(vault, 'wiki', 'index.md'), '# Index\n');
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(vault, rel)), { recursive: true });
    await writeFile(join(vault, rel), text);
  }
  const config = defaultConfig('lite');
  config.vault.path = vault;
  config.readOnly = false;
  const configFile = join(base, 'config.json');
  await writeFile(configFile, JSON.stringify(config));
  const env = {
    HOME: home,
    XDG_CONFIG_HOME: join(base, 'xdg-config'),
    XDG_DATA_HOME: join(base, 'xdg-data'),
    XDG_STATE_HOME: join(base, 'xdg-state'),
    BRAINATLAS_PLATFORM: 'linux',
    BRAINATLAS_CONFIG: configFile,
    BRAINATLAS_VAULT: vault,
    PATH: process.env.PATH ?? '',
  };
  return { base, release, home, vault, env, stateDir: join(base, 'xdg-state', 'brainatlas') };
}

export const nodeFlags = ['--preserve-symlinks', '--preserve-symlinks-main'];

export function runCli(install, args, { env = {}, stdin = '' } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(
      process.execPath,
      [...nodeFlags, join(install.release, 'packages/cli/bin/brainatlas.mjs'), ...args],
      { env: { ...install.env, ...env }, cwd: install.base }
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (status) => resolvePromise({ status, stdout, stderr }));
    child.stdin.end(stdin);
  });
}
