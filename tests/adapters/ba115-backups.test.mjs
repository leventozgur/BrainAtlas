// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { adapterKit, loadConfig, resolvePaths } from '../../packages/core/src/index.mjs';
import { recordManagedWrite, snapshotPath } from '../../packages/cli/src/install-manifest.mjs';
import * as claudeCode from '../../packages/adapters/claude-code/src/index.mjs';
import { cleanEnv } from '../cli/clean-env.mjs';

const BIN = resolve('packages/cli/bin/brainatlas.mjs');
const skip = process.platform === 'win32';

async function listAll(root) {
  const found = [];
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true }))
    if (entry.isFile()) found.push(join(entry.parentPath ?? entry.path, entry.name));
  return found;
}
const siblings = async (root) => (await listAll(root)).filter((file) => /\.bak\./.test(file));
const treeBackups = async (dataDir) =>
  (await listAll(join(dataDir, 'install-backups'))).filter((file) => !file.endsWith('.before'));
const modeOf = async (file) => (await stat(file)).mode & 0o777;

async function moduleFixture(t, channel = 'cli') {
  const base = await mkdtemp(join(tmpdir(), 'ba115-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const dataDir = join(base, 'data');
  await mkdir(home, { recursive: true });
  let tick = 0;
  const ctxFor = (shim = '/opt/brainatlas/bin/brainatlas') => ({
    env: { HOME: home, BRAINATLAS_PLATFORM: 'linux' },
    platform: 'linux',
    scope: 'global',
    nodePath: '/opt/node',
    shimPath: shim,
    config: { channel, vault: { path: join(home, 'vault') } },
    paths: { stateDir: join(base, 'state'), dataDir },
    now: new Date(Date.UTC(2026, 10, 8, 10, 0, tick++)),
  });
  return { base, home, dataDir, ctxFor };
}

async function cliFixture(t, { channel = 'cli', seed = true } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'ba115-cli-'));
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
  const originals = {
    '.claude.json': '{\n  "projects": {}\n}\n',
    'CLAUDE.md': 'my notes\n',
    '.claude/skills/brainatlas/SKILL.md': 'my own skill\n',
  };
  if (seed)
    for (const [rel, text] of Object.entries(originals)) {
      await mkdir(dirname(join(home, rel)), { recursive: true });
      await writeFile(join(home, rel), text);
    }
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8', shell: false });
  const ok = (...args) => {
    const result = run(...args, '--json');
    assert.equal(result.status, 0, result.stderr + result.stdout);
    return JSON.parse(result.stdout);
  };
  const channelArgs = channel === 'cli' ? ['--channel', 'cli'] : [];
  ok('init', '--yes', '--vault', vault, '--agents', 'claude-code,kiro', ...channelArgs);
  return { base, home, vault, env, paths, run, ok, originals };
}

test('BA-115 init writes backups under install-backups only, with private modes', { skip }, async (t) => {
  const f = await cliFixture(t);
  assert.deepEqual(await siblings(f.home), []);
  const backups = await treeBackups(f.paths.dataDir);
  const rels = backups.map((file) => file.slice(join(f.paths.dataDir, 'install-backups').length + 1));
  assert.ok(
    rels.some((rel) => /^claude-code\/CLAUDE\.md\.\d{8}T\d{9}Z$/.test(rel)),
    rels.join('\n')
  );
  assert.ok(rels.some((rel) => /^claude-code\/\.claude\/skills\/brainatlas\/SKILL\.md\.\d{8}T\d{9}Z$/.test(rel)));
  for (const file of backups) assert.equal(await modeOf(file), 0o600, file);
  for (let dir = dirname(backups[0]); dir !== f.paths.dataDir; dir = dirname(dir))
    assert.equal(await modeOf(dir), 0o700, dir);
  const skill = backups.find((file) => file.includes('SKILL.md.'));
  assert.equal(await readFile(skill, 'utf8'), 'my own skill\n');
});

test('BA-115 uninstall restores the originals from the install manifest backups', { skip }, async (t) => {
  const f = await cliFixture(t);
  const uninstalled = f.run('uninstall', '--keep-vault', '--json');
  assert.equal(uninstalled.status, 0, uninstalled.stderr + uninstalled.stdout);
  for (const [rel, text] of Object.entries(f.originals))
    assert.equal(await readFile(join(f.home, rel), 'utf8'), text, rel);
  assert.deepEqual(await siblings(f.home), []);
});

test('BA-115 uninstall still removes a legacy sibling backup recorded by an older release', { skip }, async (t) => {
  const f = await cliFixture(t);
  const legacy = join(f.home, '.claude/skills/brainatlas/SKILL.md.bak.20261108T101112000Z');
  await writeFile(legacy, 'my own skill\n');
  await recordManagedWrite(f.paths, legacy, {
    before: null,
    after: await snapshotPath(legacy),
    owner: 'claude-code',
    role: 'adapter-backup',
  });
  const uninstalled = f.run('uninstall', '--keep-vault', '--json');
  assert.equal(uninstalled.status, 0, uninstalled.stderr + uninstalled.stdout);
  assert.equal(await readFile(join(f.home, '.claude/skills/brainatlas/SKILL.md'), 'utf8'), 'my own skill\n');
  assert.deepEqual(await siblings(f.home), []);
});

test(
  'BA-115 an update that changes adapter files writes no sibling backup and a block-only change none at all',
  { skip },
  async (t) => {
    const { home, dataDir, ctxFor } = await moduleFixture(t);
    await writeFile(join(home, 'CLAUDE.md'), 'my notes\n');
    const first = ctxFor('/one/brainatlas');
    await claudeCode.apply(claudeCode.plan(first), first);
    const afterInstall = await treeBackups(dataDir);
    assert.equal(afterInstall.length, 1);
    assert.ok(afterInstall[0].includes('CLAUDE.md.'));
    const second = ctxFor('/two/brainatlas');
    const planned = claudeCode.plan(second);
    assert.ok(planned.changes.some((change) => change.file === join(home, 'CLAUDE.md')));
    await claudeCode.apply(planned, second);
    assert.ok((await readFile(join(home, 'CLAUDE.md'), 'utf8')).includes('/two/brainatlas'));
    assert.deepEqual(await treeBackups(dataDir), afterInstall);
    assert.deepEqual(await siblings(home), []);
  }
);

test('BA-115 a managed block that is not recorded as owned is backed up before it is replaced', { skip }, async (t) => {
  const { base, home, dataDir, ctxFor } = await moduleFixture(t);
  await writeFile(join(home, 'CLAUDE.md'), 'my notes\n');
  const first = ctxFor('/one/brainatlas');
  await claudeCode.apply(claudeCode.plan(first), first);
  await rm(join(base, 'state', 'adapters', 'claude-code', 'owned.json'));
  const second = ctxFor('/two/brainatlas');
  await claudeCode.apply(claudeCode.plan(second), second);
  const names = (await treeBackups(dataDir)).filter((file) => file.includes('CLAUDE.md.'));
  assert.equal(names.length, 2);
  assert.deepEqual(await siblings(home), []);
});

test('BA-115 a run that writes the same file twice creates one backup', { skip }, async (t) => {
  const { home, dataDir, ctxFor } = await moduleFixture(t, 'mcp');
  await mkdir(join(home, '.claude'), { recursive: true });
  await writeFile(join(home, '.claude.json'), '{\n  "projects": {}\n}\n');
  const ctx = ctxFor();
  const planned = claudeCode.plan(ctx);
  const mcp = planned.changes.find((change) => change.file === join(home, '.claude.json'));
  await claudeCode.apply({ ...planned, changes: [...planned.changes, mcp] }, ctx);
  const backups = (await treeBackups(dataDir)).filter((file) => file.includes('.claude.json.'));
  assert.equal(backups.length, 1);
  assert.equal(await readFile(backups[0], 'utf8'), '{\n  "projects": {}\n}\n');
  const shared = await adapterKit.writeBackup(ctx, 'claude-code', join(home, 'x.json'), 'first');
  assert.equal(await adapterKit.writeBackup(ctx, 'claude-code', join(home, 'x.json'), 'second'), shared);
  assert.equal(await readFile(shared, 'utf8'), 'first');
});

test('BA-115 files outside HOME are kept under _root', { skip }, async (t) => {
  const { dataDir, ctxFor } = await moduleFixture(t);
  const ctx = ctxFor();
  const outside = join(tmpdir(), 'ba115-elsewhere', 'file.txt');
  const target = await adapterKit.writeBackup(ctx, 'kiro', outside, 'data');
  assert.ok(target.startsWith(join(dataDir, 'install-backups', 'kiro', '_root')));
  assert.ok(target.includes(`${join('ba115-elsewhere', 'file.txt')}.`));
  assert.equal(await modeOf(target), 0o600);
});

test('BA-115 config migration backs up into install-backups/core', { skip }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'ba115-config-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  await mkdir(join(home, 'config', 'brainatlas'), { recursive: true });
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, 'config'), XDG_DATA_HOME: join(home, 'data') };
  const paths = resolvePaths({ platform: 'linux', env });
  const original = '{\n  "profile": "lite", "vault": {"path":"/vault"}\n}\n';
  await writeFile(paths.configFile, original);
  const loaded = await loadConfig({ paths, env });
  assert.equal(loaded.schemaVersion, 1);
  assert.deepEqual(await siblings(home), []);
  const [backup] = await treeBackups(paths.dataDir);
  assert.match(backup, /install-backups\/core\/.*config\.json\.\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/);
  assert.equal(await readFile(backup, 'utf8'), original);
  assert.equal(await modeOf(backup), 0o600);
});

test('BA-115 prune plan lists every backup kind and apply keeps the newest three per file', { skip }, async (t) => {
  const f = await cliFixture(t);
  const hook = join(f.home, '.kiro/hooks/brainatlas.json');
  await mkdir(dirname(hook), { recursive: true });
  await writeFile(hook, '{}\n');
  await recordManagedWrite(f.paths, hook, {
    before: null,
    after: await snapshotPath(hook),
    owner: 'kiro',
    role: 'adapter-config',
  });
  const stamps = [1, 2, 3, 4, 5].map((day) => ({
    day,
    dash: `2026-01-0${day}T00-00-00-000Z`,
    compact: `202601${String(day).padStart(2, '0')}T000000000Z`,
  }));
  const touch = async (file, text, day) => {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
    await utimes(file, new Date(2026, 0, day), new Date(2026, 0, day));
    return file;
  };
  const legacy = {};
  for (const rel of ['.claude/skills/brainatlas/SKILL.md', 'CLAUDE.md', '.kiro/hooks/brainatlas.json']) {
    legacy[rel] = [];
    for (const stamp of stamps) legacy[rel].push(await touch(join(f.home, `${rel}.bak.${stamp.dash}`), rel, stamp.day));
  }
  const manual = await touch(join(f.home, '.claude/skills/brainatlas/SKILL.md.bak.manual'), 'mine', 1);
  const tree = join(f.paths.dataDir, 'install-backups', 'claude-code', '.claude/skills/brainatlas/SKILL.md');
  const newTree = [];
  for (const stamp of stamps) newTree.push(await touch(`${tree}.${stamp.compact}`, 'tree', stamp.day));
  const beforeFiles = (await listAll(f.paths.dataDir)).filter((file) => file.endsWith('.before'));
  assert.ok(beforeFiles.length > 0);

  const plan = f.ok('standard', 'migrate', '--prune-backups');
  const steps = plan.steps.filter((step) => step.kind === 'adapter-backups');
  const find = (suffix) => steps.find((step) => step.path.endsWith(suffix));
  const skillSibling = find('~/.claude/skills/brainatlas/SKILL.md');
  assert.equal(skillSibling.detail, 5);
  assert.equal(find('~/CLAUDE.md').detail, 5);
  assert.equal(find('~/.kiro/hooks/brainatlas.json').detail, 5);
  const skillTree = steps.find((step) =>
    step.path.includes('install-backups/claude-code/.claude/skills/brainatlas/SKILL.md')
  );
  assert.equal(skillTree.detail, 6);
  assert.equal(skillTree.wouldDelete.length, 3);
  assert.equal(skillSibling.wouldDelete.length, 2);
  for (const file of [...legacy['CLAUDE.md'], ...newTree]) await stat(file);

  f.ok('standard', 'migrate', '--apply', '--prune-backups');
  for (const files of Object.values(legacy)) {
    for (const file of files.slice(0, 2)) await assert.rejects(stat(file));
    for (const file of files.slice(2)) await stat(file);
  }
  for (const file of newTree.slice(0, 3)) await assert.rejects(stat(file));
  for (const file of newTree.slice(3)) await stat(file);
  assert.equal(await readFile(manual, 'utf8'), 'mine');
  for (const file of beforeFiles) await stat(file);
  assert.equal(
    f.ok('standard', 'migrate', '--prune-backups').steps.filter((step) => step.kind === 'adapter-backups').length,
    0
  );
});

test(
  'BA-115 uninstall keeps the backup tree, names it in the result and a reinstall still works',
  { skip },
  async (t) => {
    const f = await cliFixture(t);
    const before = await treeBackups(f.paths.dataDir);
    assert.ok(before.length > 0);
    const bytes = new Map();
    for (const file of before) bytes.set(file, await readFile(file));
    const folder = join(f.paths.dataDir, 'install-backups');
    const rel = folder.slice(f.home.length + 1);

    const planned = f.ok('uninstall', '--plan');
    assert.equal(planned.keptBackups, rel);

    const uninstalled = f.ok('uninstall', '--keep-vault');
    assert.equal(uninstalled.keptBackups, rel);
    assert.match(uninstalled.keptBackupsHint, /delete that folder by hand/);
    assert.ok(uninstalled.keptBackupsHint.includes(rel));
    for (const [file, data] of bytes) {
      assert.deepEqual(await readFile(file), data, file);
      assert.equal(await modeOf(file), 0o600, file);
      assert.equal(await modeOf(dirname(file)), 0o700, file);
    }
    assert.deepEqual((await listAll(folder)).sort(), [...bytes.keys()].sort());

    const vault = join(f.base, 'vault');
    f.ok('init', '--yes', '--vault', vault, '--agents', 'claude-code,kiro', '--channel', 'cli');
    const again = f.run('uninstall', '--keep-vault', '--json');
    assert.equal(again.status, 0, again.stderr + again.stdout);
    for (const file of bytes.keys()) await stat(file);
  }
);
