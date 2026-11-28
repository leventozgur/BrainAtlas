// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { renameSync as fsRealRename, writeFileSync as fsRealWrite } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  atomicWriteFile,
  atomicWriteFileSync,
  ensurePrivateDir,
  tightenPath,
} from '../../packages/core/src/util/index.mjs';
import { DEFAULT_EXCLUDE_WIKI, createSearcher } from '../../packages/core/src/retrieval/index.mjs';
import { snapshotPath, recordManagedWrite } from '../../packages/cli/src/install-manifest.mjs';
import { updateSemanticIndex, markdownChunks } from '../../modules/semantic/src/index.mjs';
import { fakeProvider, sectionPage, workspace } from '../acceptance/Q-SLOW/helpers.mjs';

const skip = process.platform === 'win32' ? 'POSIX mode bits only' : false;
const modeOf = async (file) => (await stat(file)).mode & 0o777;

async function temp(t) {
  const base = await mkdtemp(join(tmpdir(), 'ba112-core-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  return base;
}

test(
  'BA-112: ensurePrivateDir tightens an existing chain below the root and leaves everything else alone',
  { skip },
  async (t) => {
    const base = await temp(t);
    const outside = join(base, 'outside');
    const root = join(base, 'root');
    const leaf = join(root, 'a', 'b');
    await mkdir(leaf, { recursive: true });
    await mkdir(outside, { recursive: true });
    for (const dir of [outside, root, join(root, 'a'), leaf]) await chmod(dir, 0o755);
    await ensurePrivateDir(leaf, { root });
    assert.deepEqual(await Promise.all([root, join(root, 'a'), leaf].map(modeOf)), [0o700, 0o700, 0o700]);
    assert.equal(await modeOf(outside), 0o755);
    assert.equal(await modeOf(base), (await stat(base)).mode & 0o777);
    const created = join(root, 'new', 'deep');
    await ensurePrivateDir(created, { root });
    assert.equal(await modeOf(join(root, 'new')), 0o700);
    assert.equal(await modeOf(created), 0o700);
  }
);

test('BA-112: tightenPath never follows a symlink and keeps owner bits', { skip }, async (t) => {
  const base = await temp(t);
  const target = join(base, 'target');
  await mkdir(target);
  await chmod(target, 0o755);
  const link = join(base, 'link');
  await symlink(target, link);
  assert.equal(await tightenPath(link, 'dir'), false);
  assert.equal(await modeOf(target), 0o755);
  const exec = join(base, 'tool');
  await writeFile(exec, '#!/bin/sh\n');
  await chmod(exec, 0o755);
  assert.equal(await tightenPath(exec, 'file'), true);
  assert.equal(await modeOf(exec), 0o700);
  assert.equal(await tightenPath(exec, 'file'), false);
});

test(
  'BA-112: atomicWriteFile preserves an existing mode only on request and creates new files at the given mode',
  { skip },
  async (t) => {
    const base = await temp(t);
    const user = join(base, 'settings.json');
    await writeFile(user, '{}\n');
    await chmod(user, 0o664);
    await atomicWriteFile(user, '{"a":1}\n', { mode: 0o600, preserveMode: true });
    assert.equal(await modeOf(user), 0o664);
    assert.equal(await readFile(user, 'utf8'), '{"a":1}\n');
    const fresh = join(base, 'fresh.json');
    await atomicWriteFile(fresh, '{}\n', { mode: 0o600, preserveMode: true });
    assert.equal(await modeOf(fresh), 0o600);
    const ours = join(base, 'ours.json');
    await writeFile(ours, '{}\n');
    await chmod(ours, 0o644);
    await atomicWriteFile(ours, '{}\n', { mode: 0o600 });
    assert.equal(await modeOf(ours), 0o600);
  }
);

test(
  'BA-120: the retrieval index is 0600 and its state directories are 0700 even when they already exist',
  { skip },
  async (t) => {
    const base = await temp(t);
    const vault = join(base, 'vault', 'wiki');
    await mkdir(vault, { recursive: true });
    await writeFile(join(vault, 'alpha.md'), '---\nstatus: draft\n---\n# Alpha\n\nzebrafish alpha text.\n');
    const stateRoot = join(base, 'state');
    const stateDir = join(stateRoot, '0123456789abcdef');
    await mkdir(stateRoot, { recursive: true });
    await chmod(stateRoot, 0o755);
    createSearcher({ vaultDir: vault, stateDir, adoptFrom: stateRoot, exclude: DEFAULT_EXCLUDE_WIKI }).search(
      'zebrafish'
    );
    assert.equal(await modeOf(join(stateDir, 'retrieval-index.json')), 0o600);
    assert.equal(await modeOf(stateDir), 0o700);
    assert.equal(await modeOf(stateRoot), 0o700);
  }
);

test('BA-120: an adopted legacy root index is tightened to 0600', { skip }, async (t) => {
  const base = await temp(t);
  const vault = join(base, 'vault', 'wiki');
  await mkdir(vault, { recursive: true });
  await writeFile(join(vault, 'alpha.md'), '---\nstatus: draft\n---\n# Alpha\n\nzebrafish alpha text.\n');
  const stateRoot = join(base, 'state');
  const stateDir = join(stateRoot, '0123456789abcdef');
  createSearcher({ vaultDir: vault, stateDir: stateRoot, exclude: DEFAULT_EXCLUDE_WIKI });
  await chmod(join(stateRoot, 'retrieval-index.json'), 0o644);
  createSearcher({ vaultDir: vault, stateDir, adoptFrom: stateRoot, exclude: DEFAULT_EXCLUDE_WIKI }).search(
    'zebrafish'
  );
  assert.equal(await modeOf(join(stateDir, 'retrieval-index.json')), 0o600);
});

test('BA-120: the semantic index and its directories are private, including pre-existing ones', { skip }, async (t) => {
  const w = await workspace(t, { 'page.md': sectionPage('Page', 3) });
  await mkdir(join(w.semanticDir), { recursive: true });
  await chmod(w.stateDir, 0o755);
  await chmod(w.semanticDir, 0o755);
  const provider = fakeProvider({});
  await updateSemanticIndex({
    corpusDir: w.wiki,
    stateDir: w.stateDir,
    provider,
    chunkMarkdown: markdownChunks,
    now: provider.clock.now,
  });
  assert.equal(await modeOf(w.stateDir), 0o700);
  assert.equal(await modeOf(w.semanticDir), 0o700);
  assert.equal(await modeOf(join(w.semanticDir, 'index.json')), 0o600);
});

test('BA-112: install-backups is tightened when it already exists and the backup copy is 0600', { skip }, async (t) => {
  const base = await temp(t);
  const dataDir = join(base, 'data');
  const backups = join(dataDir, 'install-backups');
  await mkdir(backups, { recursive: true });
  await chmod(backups, 0o755);
  const config = join(base, 'user-config.json');
  await writeFile(config, '{"user":true}\n');
  await chmod(config, 0o644);
  const paths = { dataDir, installManifest: join(dataDir, 'install-manifest.json') };
  const before = await snapshotPath(config);
  const entry = await recordManagedWrite(paths, config, { before });
  assert.equal(await modeOf(backups), 0o700);
  assert.equal(await modeOf(entry.backupPath), 0o600);
  assert.equal(await modeOf(config), 0o644);
});

test('BA-112: the sync atomic writer creates a 0600 file and never chmods, like the async one', { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ba112-sync-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  const fsSyncOps = {
    writeFileSync: (...args) => (calls.push('write'), fsRealWrite(...args)),
    renameSync: (...args) => (calls.push('rename'), fsRealRename(...args)),
    unlinkSync: () => {},
    chmodSync: () => calls.push('chmod'),
  };
  await atomicWriteFileSync(join(dir, 'a.json'), '{}', { mode: 0o600, fsSyncOps });
  assert.deepEqual(calls, ['write', 'rename']);
  assert.equal((await stat(join(dir, 'a.json'))).mode & 0o777, 0o600);
  atomicWriteFileSync(join(dir, 'b.json'), '{}', { mode: 0o600 });
  assert.equal((await stat(join(dir, 'b.json'))).mode & 0o777, 0o600);
});
