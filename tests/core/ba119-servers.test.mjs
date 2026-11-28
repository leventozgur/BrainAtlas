// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createSearcher,
  createStaleGuard,
  isLive,
  parseElapsedMs,
  processStartMs,
  installedRelease,
  pruneServers,
  registerServer,
  releaseOfUrl,
  scanServers,
  staleServerFinding,
} from '../../packages/core/src/index.mjs';

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ba119-core-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('releaseOfUrl reads the release name from an installed path only', () => {
  assert.equal(releaseOfUrl('file:///h/data/releases/0.1.0-rc.22/packages/mcp/src/index.mjs'), '0.1.0-rc.22');
  assert.equal(
    releaseOfUrl('file:///h/data/releases/0.1.0-rc.22/node_modules/@brainatlas/core/src/a.mjs'),
    '0.1.0-rc.22'
  );
  assert.equal(releaseOfUrl('file:///h/src/BrainAtlas/packages/core/src/servers/index.mjs'), null);
});

test('the stale guard compares the install with its own release and caches for the ttl', async (t) => {
  const dir = await temp(t);
  await mkdir(join(dir, 'releases', 'a'), { recursive: true });
  await mkdir(join(dir, 'releases', 'b'), { recursive: true });
  const current = join(dir, 'current');
  await symlink('releases/a', current);
  assert.equal(installedRelease(current), 'a');
  let clock = 1000;
  const guard = createStaleGuard({ currentDir: current, release: 'a', ttlMs: 2000, now: () => clock });
  assert.equal(guard(), false);
  await rm(current);
  await symlink('releases/b', current);
  clock += 1999;
  assert.equal(guard(), false);
  clock += 2;
  assert.equal(guard(), true);
  assert.equal(createStaleGuard({ currentDir: current, release: null })(), false);
  assert.equal(createStaleGuard({ currentDir: join(dir, 'missing'), release: 'a' })(), false);
});

test('registerServer writes a private entry, prunes dead entries and removes its own', async (t) => {
  const state = await temp(t);
  const dir = join(state, 'servers');
  await mkdir(dir, { recursive: true });
  const dead = { pid: 999999999, version: 'old', release: 'old', startedAt: new Date().toISOString() };
  await writeFile(join(dir, '999999999.json'), JSON.stringify(dead));
  await writeFile(join(dir, 'garbage.json'), 'not json');
  const entry = registerServer({ stateDir: state, release: 'r1' });
  assert.deepEqual((await readdir(dir)).sort(), ['garbage.json', `${process.pid}.json`].sort());
  if (process.platform !== 'win32') {
    assert.equal((await stat(entry.file)).mode & 0o777, 0o600);
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
  }
  const { live } = scanServers(state);
  assert.equal(live.length, 1);
  assert.equal(live[0].pid, process.pid);
  assert.equal(staleServerFinding(state, 'r1'), null);
  assert.equal(staleServerFinding(state, 'r2')?.count, 1);
  assert.equal(staleServerFinding(state, null), null);
  entry.remove();
  entry.remove();
  assert.deepEqual(await readdir(dir), ['garbage.json']);
  assert.equal(pruneServers(state), 0);
});

test('a searcher whose state directory is the legacy root never writes a cache there', async (t) => {
  const base = await temp(t);
  const vault = join(base, 'wiki');
  await mkdir(vault);
  await writeFile(join(vault, 'a.md'), '---\ntitle: A\ntype: concept\n---\nAlpha.\n');
  const root = join(base, 'state');
  const searcher = createSearcher({ vaultDir: vault, stateDir: root, adoptFrom: root });
  await searcher.refresh();
  assert.match(JSON.stringify(searcher.search('Alpha')), /a\.md/);
  await assert.rejects(stat(root));
  const perVault = join(root, 'v1');
  const normal = createSearcher({ vaultDir: vault, stateDir: perVault, adoptFrom: root });
  await normal.refresh();
  assert.deepEqual(await readdir(perVault), ['retrieval-index.json']);
  assert.ok(!(await readdir(root)).includes('retrieval-index.json'));
});

test('process start time comes from elapsed time, not a local-time string', () => {
  assert.equal(parseElapsedMs('42'), 42000);
  assert.equal(parseElapsedMs('00:05'), 5000);
  assert.equal(parseElapsedMs(' 01:02:03 '), 3723000);
  assert.equal(parseElapsedMs('2-03:04:05'), ((2 * 24 + 3) * 3600 + 4 * 60 + 5) * 1000);
  assert.equal(parseElapsedMs(''), null);
  assert.equal(parseElapsedMs('Sat Nov 28 10:00:00 2026'), null);
  const now = () => 1_000_000_000;
  const probeOf = (answers) => (field) => answers[field] ?? '';
  assert.equal(processStartMs(1, { probe: probeOf({ etimes: '100' }), now }), 1_000_000_000 - 100_000);
  assert.equal(processStartMs(1, { probe: probeOf({ etime: '01:40' }), now }), 1_000_000_000 - 100_000);
  const lstart = 'Sat Nov 28 10:00:00 2026';
  assert.equal(processStartMs(1, { probe: probeOf({ lstart }), now }), Date.parse(lstart));
  assert.equal(processStartMs(1, { probe: probeOf({}), now }), null);
  assert.equal(
    processStartMs(1, {
      probe: () => {
        throw new Error('boom');
      },
      now,
    }),
    null
  );
});

test('a live pid is a stale server only when it started no later than the entry, within tolerance', () => {
  const startedAt = '2026-11-28T10:00:00.000Z';
  const at = Date.parse(startedAt);
  const kill = () => {};
  const live = (startMs) => isLive({ pid: 7, startedAt }, { kill, startMs: () => startMs });
  assert.equal(live(at - 3_600_000), true);
  assert.equal(live(at + 4000), true);
  assert.equal(live(at + 6000), false);
  assert.equal(live(null), true);
  const gone = () => {
    throw Object.assign(new Error('gone'), { code: 'ESRCH' });
  };
  assert.equal(isLive({ pid: 7, startedAt }, { kill: gone, startMs: () => at }), false);
  const denied = () => {
    throw Object.assign(new Error('denied'), { code: 'EPERM' });
  };
  assert.equal(isLive({ pid: 7, startedAt }, { kill: denied, startMs: () => at }), true);
});

test('the real probe finds this process start within the tolerance', () => {
  const started = processStartMs(process.pid);
  if (started === null) return;
  const expected = Date.now() - process.uptime() * 1000;
  assert.ok(Math.abs(started - expected) < 3000, `${started} vs ${expected}`);
});
