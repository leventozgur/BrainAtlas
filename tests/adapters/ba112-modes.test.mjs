// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, cp, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { adapterKit } from '../../packages/core/src/index.mjs';
import * as claudeCode from '../../packages/adapters/claude-code/src/index.mjs';
import * as codex from '../../packages/adapters/codex/src/index.mjs';
import * as copilot from '../../packages/adapters/copilot-vscode/src/index.mjs';
import * as gemini from '../../packages/adapters/gemini-cli/src/index.mjs';
import * as kiro from '../../packages/adapters/kiro/src/index.mjs';

const skip = process.platform === 'win32' ? 'POSIX mode bits only' : false;
const now = new Date('2026-11-08T12:00:00.000Z');
const nodePath = '/opt/node/bin/node';
const shimPath = '/opt/brainatlas/bin/brainatlas';

async function walk(root, dir = root, out = new Map()) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await walk(root, full, out);
    else out.set(full.slice(root.length), (await stat(full)).mode & 0o777);
  }
  return out;
}

async function loosen(home) {
  for (const file of (await walk(home)).keys()) await chmod(join(home, file), 0o664);
}

const CASES = [
  {
    name: 'claude-code',
    adapter: claudeCode,
    seed: async (home) => {
      await mkdir(join(home, '.claude'), { recursive: true });
      const fixtures = resolve('tests/adapters/claude-code/fixtures/existing');
      await cp(join(fixtures, '.claude.json'), join(home, '.claude.json'));
      await cp(join(fixtures, 'settings.json'), join(home, '.claude', 'settings.json'));
      await cp(join(fixtures, 'CLAUDE.md'), join(home, 'CLAUDE.md'));
    },
    ctx: (home, base) => ({
      env: { HOME: home, XDG_STATE_HOME: join(base, 'state') },
      platform: 'linux',
      scope: 'global',
      nodePath,
      shimPath,
      now,
    }),
  },
  {
    name: 'codex',
    adapter: codex,
    seed: (home) => cp(resolve('tests/adapters/codex/fixtures/existing'), home, { recursive: true }),
    ctx: (home, base) => ({
      env: { HOME: home },
      platform: 'linux',
      config: { vault: { path: join(base, 'vault') } },
      paths: { stateDir: join(base, 'state') },
      scope: 'global',
      vaultDir: join(base, 'vault'),
      nodePath,
      shimPath,
      now,
    }),
  },
  {
    name: 'copilot-vscode',
    adapter: copilot,
    seed: (home) => cp(resolve('tests/adapters/copilot-vscode/fixtures/existing'), home, { recursive: true }),
    ctx: (home) => ({
      env: { HOME: home, BRAINATLAS_PLATFORM: 'linux' },
      platform: 'linux',
      scope: 'global',
      config: { vault: { path: join(home, 'vault') }, agents: { copilot: {} } },
      paths: { stateDir: join(home, '.state'), vault: join(home, 'vault') },
      nodePath,
      shimPath,
      now,
    }),
  },
  {
    name: 'gemini-cli',
    adapter: gemini,
    seed: async (home) => {
      await mkdir(join(home, '.gemini'), { recursive: true });
      await writeFile(join(home, '.gemini', 'settings.json'), '{\n  "theme": "dark"\n}\n');
      await writeFile(join(home, 'GEMINI.md'), '# My notes\n');
    },
    ctx: (home, base) => ({
      env: { HOME: home, XDG_STATE_HOME: join(base, 'state') },
      platform: 'linux',
      scope: 'global',
      vaultDir: join(base, 'vault'),
      nodePath,
      shimPath,
      now,
    }),
  },
  {
    name: 'kiro',
    adapter: kiro,
    seed: async (home) => {
      await mkdir(join(home, '.kiro', 'settings'), { recursive: true });
      await writeFile(join(home, '.kiro', 'settings', 'mcp.json'), '{\n  "mcpServers": {}\n}\n');
    },
    ctx: (home) => ({
      env: { HOME: home },
      config: { vault: { path: home } },
      scope: 'global',
      nodePath,
      shimPath,
      paths: { stateDir: join(home, '.state') },
      now,
    }),
  },
];

for (const item of CASES)
  test(`BA-112: ${item.name} keeps the mode of user config files and writes 0600 backups`, { skip }, async (t) => {
    const base = await mkdtemp(join(tmpdir(), 'ba112-adapter-'));
    t.after(() => rm(base, { recursive: true, force: true }));
    const home = join(base, 'home');
    await mkdir(home, { recursive: true });
    await item.seed(home);
    await loosen(home);
    const before = await walk(home);
    const ctx = item.ctx(home, base);
    const planned = await item.adapter.plan(ctx);
    assert.ok(planned.changes.length > 0);
    await item.adapter.apply(planned, ctx);
    const after = await walk(home);
    let backups = 0;
    for (const [file, mode] of after) {
      if (file.includes('install-backups') && adapterKit.TREE_BACKUP.test(file.split('/').at(-1))) {
        backups += 1;
        assert.equal(mode, 0o600, `${item.name} backup ${file}`);
      } else if (before.has(file)) assert.equal(mode, before.get(file), `${item.name} user file ${file}`);
    }
    assert.ok(backups > 0, 'an existing config was backed up');
  });
