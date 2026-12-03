// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { defaultConfig } from '../../packages/core/src/config/index.mjs';
import { initVault } from '../../packages/core/src/vault/index.mjs';
import { VERSION } from '../../packages/core/src/meta/index.mjs';
import { createServer } from '../../packages/mcp/src/index.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

test('MCP server reports the core package version', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'ba142-version-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const vault = join(base, 'vault');
  await mkdir(home, { recursive: true });
  await initVault(vault);
  const config = defaultConfig('lite');
  config.vault.path = vault;
  const server = createServer({
    config,
    paths: { vaultDir: vault, stateDir: join(home, 'state') },
    env: { HOME: home, BRAINATLAS_PLATFORM: 'linux' },
  });
  const client = new Client({ name: 'ba142-version', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    assert.equal(client.getServerVersion()?.version, VERSION);
  } finally {
    await client.close().catch(() => {});
    await server.close().catch(() => {});
  }
});

test('every package version matches the core version', async () => {
  const manifests = await Promise.all(
    [
      'package.json',
      'packages/core/package.json',
      'packages/cli/package.json',
      'packages/hooks/package.json',
      'packages/mcp/package.json',
    ].map(async (rel) => JSON.parse(await readFile(join(root, rel), 'utf8')))
  );
  for (const manifest of manifests) assert.equal(manifest.version, VERSION);
});
