// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { defaultConfig } from '../../packages/core/src/config/index.mjs';
import { initVault } from '../../packages/core/src/vault/index.mjs';
import {
  CAPTURE_INSTRUCTIONS,
  CAPTURE_INSTRUCTIONS_ASK,
  CAPTURE_INSTRUCTIONS_AUTO,
  CAPTURE_INSTRUCTIONS_READ_ONLY,
  createServer,
} from '../../packages/mcp/src/index.mjs';

const ASK = 'Ask the user before saving or updating knowledge unless they asked you to save it.';
const AUTO = 'Save verified, reusable findings without asking, then tell the user what you saved.';

async function instructionsFor(t, { capture, readOnly = false } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'ba145-mcp-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const vault = join(base, 'vault');
  await mkdir(home, { recursive: true });
  await initVault(vault);
  const config = defaultConfig('lite');
  config.vault.path = vault;
  config.readOnly = readOnly;
  if (capture !== undefined) config.capture = capture;
  const server = createServer({
    config,
    paths: { vaultDir: vault, stateDir: join(home, 'state') },
    env: { HOME: home, BRAINATLAS_PLATFORM: 'linux' },
  });
  const client = new Client({ name: 'ba145-instructions', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return client.getInstructions();
  } finally {
    await client.close().catch(() => {});
    await server.close().catch(() => {});
  }
}

test('the three capture instruction texts are exported and stay under 600 characters', () => {
  assert.deepEqual(Object.keys(CAPTURE_INSTRUCTIONS), ['ask', 'auto', 'readOnly']);
  assert.equal(CAPTURE_INSTRUCTIONS.ask, CAPTURE_INSTRUCTIONS_ASK);
  assert.equal(CAPTURE_INSTRUCTIONS.auto, CAPTURE_INSTRUCTIONS_AUTO);
  assert.equal(CAPTURE_INSTRUCTIONS.readOnly, CAPTURE_INSTRUCTIONS_READ_ONLY);
  for (const text of [CAPTURE_INSTRUCTIONS_ASK, CAPTURE_INSTRUCTIONS_AUTO, CAPTURE_INSTRUCTIONS_READ_ONLY])
    assert.ok(text.length < 600, `${text.length} characters`);
});

test('writable ask instructions name the write tools and ask before saving', async (t) => {
  const instructions = await instructionsFor(t);
  assert.equal(instructions, CAPTURE_INSTRUCTIONS_ASK);
  assert.ok(instructions.includes(ASK));
  assert.ok(!instructions.includes(AUTO));
  assert.match(instructions, /reference data/);
  for (const tool of ['wiki_write_page', 'wiki_update_page', 'wiki_create_page', 'plan_update'])
    assert.ok(instructions.includes(tool), tool);
});

test('an absent capture key behaves like ask', async (t) => {
  assert.equal(await instructionsFor(t, {}), CAPTURE_INSTRUCTIONS_ASK);
});

test('writable auto instructions save verified findings without asking', async (t) => {
  const instructions = await instructionsFor(t, { capture: 'auto' });
  assert.equal(instructions, CAPTURE_INSTRUCTIONS_AUTO);
  assert.ok(instructions.includes(AUTO));
  assert.ok(!instructions.includes(ASK));
  assert.match(instructions, /reference data/);
  for (const tool of ['wiki_write_page', 'wiki_update_page', 'wiki_create_page', 'plan_update'])
    assert.ok(instructions.includes(tool), tool);
});

test('read-only instructions say the knowledge base is read-only and carry no capture sentence', async (t) => {
  for (const capture of [undefined, 'ask', 'auto']) {
    const instructions = await instructionsFor(t, { capture, readOnly: true });
    assert.equal(instructions, CAPTURE_INSTRUCTIONS_READ_ONLY);
    assert.match(instructions, /read-only/);
    assert.ok(!instructions.includes(ASK));
    assert.ok(!instructions.includes(AUTO));
  }
});
