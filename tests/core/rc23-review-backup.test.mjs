// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TREE_BACKUP, backupTarget, writeBackup } from '../../packages/core/src/adapter-kit/backup.mjs';
import { refreshVaultPolicy } from '../../packages/core/src/vault/policy.mjs';

const skip = process.platform === 'win32' ? 'POSIX mode bits only' : false;
const modeOf = async (path) => (await stat(path)).mode & 0o777;

async function sandbox(t) {
  const base = await mkdtemp(join(tmpdir(), 'rc23-backup-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  return base;
}

const contextOf = (base) => ({
  env: { HOME: base },
  paths: { dataDir: join(base, 'data') },
  now: new Date('2026-11-29T10:00:00.123Z'),
});

test('writeBackup never loses the first before-content when a stamp collides', { skip }, async (t) => {
  const base = await sandbox(t);
  const file = join(base, '.claude.json');
  const target = backupTarget(contextOf(base), 'core', file);
  assert.equal(await writeBackup(contextOf(base), 'core', file, 'one'), target);
  assert.equal(await writeBackup(contextOf(base), 'core', file, 'one'), target);
  assert.equal(await writeBackup(contextOf(base), 'core', file, 'two'), `${target}.1`);
  assert.equal(await writeBackup(contextOf(base), 'core', file, 'two'), `${target}.1`);
  assert.equal(await writeBackup(contextOf(base), 'core', file, 'three'), `${target}.2`);
  assert.equal(await readFile(target, 'utf8'), 'one');
  assert.equal(await readFile(`${target}.1`, 'utf8'), 'two');
  assert.equal(await readFile(`${target}.2`, 'utf8'), 'three');
  assert.equal(await modeOf(`${target}.1`), 0o600);
  assert.equal(TREE_BACKUP.test(`${target}.1`.split('/').at(-1)), false);
});

test('vault policy backups are private', { skip }, async (t) => {
  const base = await sandbox(t);
  const vault = join(base, 'vault');
  await mkdir(vault);
  await writeFile(
    join(vault, 'AGENTS.md'),
    '# Mine\n<!-- brainatlas:managed v=1 sha256=' + '0'.repeat(64) + ' -->\nx\n<!-- /brainatlas:managed -->\n'
  );
  const result = await refreshVaultPolicy({ vaultDir: vault, force: true });
  assert.equal(result.changes[0].action, 'update');
  const root = join(vault, '.brainatlas', 'backups');
  assert.equal(await modeOf(root), 0o700);
  const [stamp] = await readdir(root);
  assert.equal(await modeOf(join(root, stamp)), 0o700);
  assert.equal(await modeOf(join(root, stamp, 'AGENTS.md')), 0o600);
});
