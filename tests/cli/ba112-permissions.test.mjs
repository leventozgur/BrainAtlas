// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolvePaths, vaultId } from '../../packages/core/src/index.mjs';
import { cleanEnv } from './clean-env.mjs';

const BIN = resolve('packages/cli/bin/brainatlas.mjs');
const skip = process.platform === 'win32' ? 'POSIX mode bits only' : false;
const modeOf = async (file) => (await stat(file)).mode & 0o777;

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'ba112-cli-'));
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
  const own = join(paths.stateDir, vaultId(vault));
  const orphan = join(paths.stateDir, '0123456789abcdef');
  const backups = join(paths.dataDir, 'install-backups');
  const adapterFile = join(home, '.claude.json');
  const adapterBackup = `${adapterFile}.bak.2026-01-01T00-00-00-000Z`;
  await mkdir(own, { recursive: true });
  await mkdir(orphan, { recursive: true });
  await mkdir(backups, { recursive: true });
  await writeFile(join(own, 'retrieval-index.json'), '{}');
  await writeFile(join(paths.stateDir, 'retrieval-index.json'), '{}');
  await writeFile(join(orphan, 'marker.json'), '{}');
  await writeFile(join(backups, 'abc.before'), 'x');
  await writeFile(adapterFile, '{}\n');
  await writeFile(adapterBackup, '{}\n');
  await chmod(adapterFile, 0o640);
  const loose = {
    dirs: [paths.stateDir, own, orphan, backups],
    files: [
      join(own, 'retrieval-index.json'),
      join(paths.stateDir, 'retrieval-index.json'),
      join(orphan, 'marker.json'),
      join(backups, 'abc.before'),
      adapterBackup,
    ],
  };
  for (const dir of loose.dirs) await chmod(dir, 0o755);
  for (const file of loose.files) await chmod(file, 0o644);
  return { paths, vault, own, orphan, backups, adapterFile, loose, json, env };
}

test('BA-112 BA-120: doctor reports loose permissions with stable findings and no content', { skip }, async (t) => {
  const f = await fixture(t);
  const report = f.json('doctor');
  const findings = report.permissions;
  assert.ok(findings.length >= 9);
  for (const finding of findings) {
    assert.equal(finding.code, 'loose-permissions');
    assert.deepEqual(Object.keys(finding).sort(), ['action', 'code', 'expected', 'kind', 'mode', 'path']);
    assert.ok(['0600', '0700'].includes(finding.expected));
    assert.match(finding.action, /brainatlas standard migrate/);
    assert.doesNotMatch(finding.path, /^\//);
  }
  const rels = findings.map((finding) => finding.path);
  assert.ok(rels.includes('state'));
  assert.ok(rels.includes(`state/${vaultId(f.vault)}/retrieval-index.json`));
  assert.ok(rels.includes('state/retrieval-index.json'));
  assert.ok(rels.includes('install-backups'));
  assert.ok(rels.some((rel) => rel === '~/.claude.json.bak.2026-01-01T00-00-00-000Z'));
  assert.ok(report.warnings.some((warning) => warning.startsWith('loose-permissions: install-backups ')));
  assert.equal(await modeOf(f.backups), 0o755);
});

test(
  'BA-112 BA-120: standard migrate lists the permissions step and --apply tightens only BrainAtlas files',
  { skip },
  async (t) => {
    const f = await fixture(t);
    const plan = f.json('standard', 'migrate');
    const step = plan.steps.find((item) => item.kind === 'permissions');
    assert.ok(step, 'plan lists a permissions step');
    assert.match(step.detail, /0600\/0700/);
    assert.equal(await modeOf(f.backups), 0o755);
    assert.equal(await modeOf(f.loose.files[0]), 0o644);

    const applied = f.json('standard', 'migrate', '--apply');
    assert.equal(applied.error, undefined);
    assert.ok(applied.steps.some((item) => item.kind === 'permissions'));
    assert.equal(await modeOf(f.backups), 0o700);
    assert.equal(await modeOf(f.paths.stateDir), 0o700);
    assert.equal(await modeOf(f.own), 0o700);
    assert.equal(await modeOf(join(f.own, 'retrieval-index.json')), 0o600);
    assert.equal(await modeOf(join(f.backups, 'abc.before')), 0o600);
    assert.equal(await modeOf(f.loose.files.at(-1)), 0o600);
    assert.equal(await modeOf(f.adapterFile), 0o640);

    const archived = join(f.paths.stateDir, 'archive');
    assert.equal(await modeOf(archived), 0o700);
    const [moved] = await readdir(archived);
    assert.equal(await modeOf(join(archived, moved)), 0o700);
    assert.equal(await modeOf(join(archived, moved, 'marker.json')), 0o600);

    const again = f.json('doctor');
    assert.deepEqual(again.permissions, []);
    assert.ok(!again.warnings.some((warning) => warning.startsWith('loose-permissions')));
    const second = f.json('standard', 'migrate');
    assert.ok(!second.steps.some((item) => item.kind === 'permissions'));
  }
);

test('BA-120: a fresh init, write and query leave no loose state files or directories', { skip }, async (t) => {
  const f = await fixture(t);
  await rm(f.paths.stateDir, { recursive: true, force: true });
  await rm(f.backups, { recursive: true, force: true });
  await rm(`${f.adapterFile}.bak.2026-01-01T00-00-00-000Z`, { force: true });
  const page = `---\ntype: concept\ntitle: "Zebra"\ngenerated: "2026-11-01"\nstatus: proposed\nsources: []\nverified: []\nstale_after: "P90D"\n---\n\n# Zebra\n\nzebrafish text.\n`;
  const env = f.env;
  const run = (input, ...args) =>
    spawnSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8', shell: false, input });
  assert.equal(run(page, 'wiki', 'write', 'concepts/zebra.md', '--json').status, 0);
  assert.equal(run(undefined, 'wiki', 'query', 'zebrafish', '--json').status, 0);
  const index = join(f.own, 'retrieval-index.json');
  assert.equal(await modeOf(index), 0o600);
  assert.equal(await modeOf(f.own), 0o700);
  assert.equal(await modeOf(f.paths.stateDir), 0o700);
  assert.deepEqual(f.json('doctor').permissions, []);
});

test('rc23 review: loose vault backups are reported relative to HOME and tightened by --apply', { skip }, async (t) => {
  const f = await fixture(t);
  const dir = join(f.vault, '.brainatlas', 'backups', '2026-01-01T00-00-00-000Z');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'AGENTS.md'), 'x');
  await chmod(dir, 0o755);
  await chmod(join(dir, 'AGENTS.md'), 0o644);
  const paths = f.json('doctor').permissions.map((finding) => finding.path);
  assert.ok(paths.some((path) => path.endsWith('.brainatlas/backups/2026-01-01T00-00-00-000Z/AGENTS.md')));
  assert.equal(f.json('standard', 'migrate', '--apply').error, undefined);
  assert.equal(await modeOf(dir), 0o700);
  assert.equal(await modeOf(join(dir, 'AGENTS.md')), 0o600);
});
