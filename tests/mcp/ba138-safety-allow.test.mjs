// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig } from '../../packages/core/src/config/index.mjs';
import { fingerprintSafetyFinding, scanPath, scanText } from '../../packages/core/src/safety/index.mjs';
import { initVault } from '../../packages/core/src/vault/index.mjs';
import { callToolInProcess } from '../../packages/mcp/src/index.mjs';

const FRONTMATTER = '---\ntype: concept\ntitle: Allowed\nstatus: proposed\nsources: []\nverified: []\n---\n';
const SECRET = 'S-ALLOW-mcp-29QaWsEdRfTg';
const CONTENT = `${FRONTMATTER}secret: "${SECRET}"\n`;

function allowEntry(path, text) {
  const finding = scanText(text).find((row) => row.ruleId === 'secret-assignment');
  assert.ok(finding, 'expected a secret-assignment finding');
  return fingerprintSafetyFinding(path, text, finding);
}

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'ba138-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const vault = join(base, 'vault');
  await mkdir(home, { recursive: true });
  await initVault(vault);
  await mkdir(join(vault, 'wiki/concepts'), { recursive: true });
  const config = defaultConfig('lite');
  config.vault.path = vault;
  config.writes = { requireExpectedSha: false };
  const options = {
    config,
    paths: { vaultDir: vault, stateDir: join(home, 'state') },
    env: { HOME: home, BRAINATLAS_PLATFORM: 'linux' },
  };
  const call = async (name, args = {}) => {
    const result = await callToolInProcess(options, name, args);
    return result.isError ? { error: result.text } : JSON.parse(result.text);
  };
  const ok = async (name, args = {}) => {
    const value = await call(name, args);
    assert.equal(value.error, undefined, `${name}: ${value.error}`);
    return value;
  };
  const fail = async (name, args = {}) => {
    const value = await call(name, args);
    assert.ok(value.error, `${name} should fail`);
    return value.error;
  };
  return { config, ok, fail };
}

test('BA138 MCP wiki write honours an exact content allow fingerprint and refuses other paths or values', async (t) => {
  const { config, ok, fail } = await fixture(t);
  const path = 'wiki/concepts/allowed.md';
  config.safety.allow = [allowEntry(path, CONTENT)];

  await ok('wiki_write_page', { path: 'concepts/allowed.md', content: CONTENT });

  const changed = CONTENT.replace(SECRET, 'S-ALLOW-mcp-changed-83LmNpQrStUv');
  assert.match(await fail('wiki_write_page', { path: 'concepts/allowed.md', content: changed }), /E_SECRET_DETECTED/u);
  assert.match(await fail('wiki_write_page', { path: 'concepts/other.md', content: CONTENT }), /E_SECRET_DETECTED/u);
});

test('BA138 MCP wiki write honours a path allow fingerprint for a denied path', async (t) => {
  const { config, ok, fail } = await fixture(t);
  const path = 'wiki/concepts/private-note.md';
  const denyGlobs = ['wiki/concepts/private-*.md'];
  config.safety.extraDenyGlobs = denyGlobs;
  const finding = scanPath(path, { extraDenyGlobs: denyGlobs })[0];
  assert.ok(finding, 'expected a denied-path finding');

  assert.match(
    await fail('wiki_write_page', { path: 'concepts/private-note.md', content: FRONTMATTER }),
    /E_SECRET_DETECTED/u
  );
  config.safety.allow = [fingerprintSafetyFinding(path, '', finding)];
  await ok('wiki_write_page', { path: 'concepts/private-note.md', content: FRONTMATTER });
});

test('BA138 MCP plan_update honours allowed planning fingerprints and still refuses a changed value', async (t) => {
  const { config, ok, fail } = await fixture(t);
  const title = `secret: "${SECRET}"`;
  const projectPath = 'planning/projects/alpha.md';
  const backlogPath = 'planning/backlog.md';
  config.safety.allow = [allowEntry(projectPath, title), allowEntry(backlogPath, title)];

  const added = await ok('plan_update', { op: 'add_project', slug: 'alpha', title, purpose: 'Allowed secret' });
  assert.equal(added.file, projectPath);

  const changedTitle = 'secret: "S-ALLOW-plan-changed-83LmNpQrStUv"';
  assert.match(
    await fail('plan_update', { op: 'add_task', project: 'alpha', title: changedTitle }),
    /E_SECRET_DETECTED/u
  );
});
