// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePaths, templatePath } from '../../packages/core/src/index.mjs';
import { cleanEnv } from './clean-env.mjs';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));

async function sourceFiles(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (['node_modules', '.git'].includes(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await sourceFiles(path, out);
    else if (/\.(mjs|js|sh)$/.test(entry.name)) out.push(path);
  }
  return out;
}

test('BA-106: no source file climbs relatively to the templates directory', async () => {
  const offenders = [];
  for (const top of ['packages', 'modules', 'vendor', 'release', 'scripts', 'install.sh']) {
    const path = join(root, top);
    const files = top === 'install.sh' ? [path] : await sourceFiles(path);
    for (const file of files) if (/\.\.\/templates\b/.test(await readFile(file, 'utf8'))) offenders.push(file);
  }
  assert.deepEqual(offenders, []);
});

test('BA-106: templatePath resolves the source tree templates directory', async () => {
  assert.equal(templatePath('vault', 'backlog.md'), join(root, 'templates', 'vault', 'backlog.md'));
  assert.ok((await stat(templatePath('pages', 'entity.md'))).isFile());
});

test(
  'BA-106: an installed release (real copies under node_modules) creates pages, plans and migrates',
  {
    timeout: 120_000,
  },
  async (t) => {
    const temp = await mkdtemp(join(tmpdir(), 'ba106-'));
    t.after(() => rm(temp, { recursive: true, force: true }));
    const output = join(temp, 'out');
    const extract = join(temp, 'extract');
    const home = join(temp, 'home');
    const vault = join(temp, 'vault');
    for (const dir of [output, extract, home, vault]) await mkdir(dir, { recursive: true });
    const env = cleanEnv({
      HOME: home,
      XDG_CONFIG_HOME: join(home, 'config'),
      XDG_DATA_HOME: join(home, 'data'),
      XDG_STATE_HOME: join(home, 'state'),
      BRAINATLAS_PLATFORM: 'linux',
      BRAINATLAS_OFFLINE: '1',
      LC_ALL: 'C',
      PATH: process.env.PATH || '/usr/bin:/bin',
    });
    const spawn = (file, args, input = '') =>
      spawnSync(file, args, { cwd: temp, env, encoding: 'utf8', input, shell: false, maxBuffer: 8 * 1024 * 1024 });
    const version = '0.1.0-ba106.1';
    const build = spawn(process.execPath, [
      join(root, 'release/build-release.mjs'),
      '--version',
      version,
      '--profile',
      'lite',
      '--out',
      output,
    ]);
    assert.equal(build.status, 0, build.stderr);
    const untar = spawn('tar', ['xzf', join(output, `brainatlas-${version}-lite.tgz`), '-C', extract]);
    assert.equal(untar.status, 0, untar.stderr);
    const installed = join(extract, `brainatlas-${version}`);
    const mcpCopy = join(installed, 'node_modules', '@brainatlas', 'mcp');
    assert.ok((await stat(mcpCopy)).isDirectory(), 'workspace packages are real copies under node_modules');
    const cli = join(installed, 'packages', 'cli', 'bin', 'brainatlas.mjs');
    const run = (args, input = '') => {
      const result = spawn(process.execPath, [cli, ...args, '--json'], input);
      assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}${result.stdout}`);
      return JSON.parse(result.stdout);
    };

    run(['init', '--yes', '--vault', vault]);
    for (const type of ['entity', 'concept', 'source', 'summary', 'query'])
      run(['wiki', 'create', type, `Installed ${type}`, '--vault', vault]);
    run(['plan', 'new', 'demo', '--title', 'Demo', '--purpose', 'Build it', '--vault', vault]);
    assert.match(await readFile(join(vault, 'planning/projects/demo.md'), 'utf8'), /Demo/);

    await rm(join(vault, 'planning'), { recursive: true, force: true });
    await rm(join(vault, '.brainatlas'), { recursive: true, force: true });
    await writeFile(join(vault, 'wiki/concepts/work-backlog.md'), '# Work backlog\n\n- ship it\n');
    const paths = resolvePaths({ platform: 'linux', env });
    await mkdir(join(paths.dataDir, 'bin'), { recursive: true });
    await writeFile(join(paths.dataDir, 'bin', 'brainatlas'), '#!/bin/sh\n');
    const migrated = run(['standard', 'migrate', '--apply']);
    assert.equal(migrated.error, undefined);
    const kinds = new Set(migrated.steps.map((step) => step.kind));
    assert.ok(kinds.has('skeleton') && kinds.has('planning-page'), [...kinds].join(','));
    assert.ok((await stat(join(vault, 'planning/backlog.md'))).isFile());
    assert.ok((await stat(join(vault, 'planning/projects/work-backlog.md'))).isFile());
  }
);
