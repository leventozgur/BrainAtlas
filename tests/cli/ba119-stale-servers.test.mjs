// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolvePaths } from '../../packages/core/src/index.mjs';
import { cleanEnv } from './clean-env.mjs';

const BIN = resolve('packages/cli/bin/brainatlas.mjs');
const ownStart = () => new Date(Date.now() - process.uptime() * 1000 + 1000).toISOString();

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'ba119-doctor-'));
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
    {
      env,
      encoding: 'utf8',
      shell: false,
    }
  );
  assert.equal(init.status, 0, init.stderr + init.stdout);
  await mkdir(join(paths.releasesDir, '0.1.0-ba119.2'), { recursive: true });
  await symlink('releases/0.1.0-ba119.2', paths.currentDir);
  const servers = join(paths.stateDir, 'servers');
  const entry = async (pid, version, startedAt = ownStart(), release = version) => {
    await mkdir(servers, { recursive: true });
    await writeFile(join(servers, `${pid}.json`), JSON.stringify({ pid, version, release, startedAt }));
  };
  return { paths, json, servers, entry };
}

test('doctor and status report a live server on an older version, never a dead one', async (t) => {
  const f = await fixture(t);
  assert.deepEqual(f.json('doctor').staleServers, []);
  await f.entry(process.pid, '0.1.0-ba119.1');
  await f.entry(999999999, '0.1.0-ba119.0');
  for (const command of ['doctor', 'status']) {
    const report = f.json(command);
    assert.equal(report.staleServers.length, 1);
    const [finding] = report.staleServers;
    assert.equal(finding.code, 'stale-mcp-server');
    assert.equal(finding.count, 1);
    assert.deepEqual(finding.versions, ['0.1.0-ba119.1']);
    assert.equal(finding.action, 'restart the agent sessions that use BrainAtlas');
    const warning = report.warnings.find((item) => item.startsWith('stale-mcp-server:'));
    assert.match(warning, /1 BrainAtlas MCP server still runs 0\.1\.0-ba119\.1 \(installed 0\.1\.0-ba119\.2\)/);
    assert.match(warning, /restart the agent sessions that use BrainAtlas/);
  }
});

test('a server on the installed version, a dev server and a reused pid are not stale', async (t) => {
  const f = await fixture(t);
  await f.entry(process.pid, '0.1.0-ba119.2');
  assert.deepEqual(f.json('doctor').staleServers, []);
  await f.entry(process.pid, 'dev', ownStart(), null);
  assert.deepEqual(f.json('doctor').staleServers, []);
  await f.entry(process.pid, '0.1.0-ba119.1', '2020-01-01T00:00:00.000Z');
  assert.deepEqual(f.json('doctor').staleServers, []);
});

test('doctor stays read-only and pruning is left to the server start and update', async (t) => {
  const f = await fixture(t);
  await f.entry(999999999, '0.1.0-ba119.0');
  f.json('doctor');
  assert.deepEqual(await readdir(f.servers), ['999999999.json']);
  if (process.platform !== 'win32') assert.equal((await stat(f.servers)).isDirectory(), true);
});
