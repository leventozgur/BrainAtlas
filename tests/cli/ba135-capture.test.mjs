// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cleanEnv } from './clean-env.mjs';

const BIN = resolve('packages/cli/bin/brainatlas.mjs');
const AGENTS = 'claude-code,codex,copilot-vscode,gemini-cli,kiro';
const ask =
  'BrainAtlas capture: when a task produces a verified, durable, reusable finding (a decision, fix, convention or how a tool behaves), end your reply by offering to save it to BrainAtlas in one short question, and save it only if the user agrees.';
const auto =
  'BrainAtlas capture: when a task produces a verified, durable, reusable finding (a decision, fix, convention or how a tool behaves), save it to BrainAtlas at the end of the task and tell the user in one line what you saved.';
const save = (channel, shim) =>
  channel === 'mcp'
    ? 'Save with the BrainAtlas MCP tools: wiki_create for a new page, wiki_update_page for an existing page.'
    : `Save with "${shim} wiki write <path>" (page on stdin), then "${shim} wiki reindex".`;

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'ba135-capture-'));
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
  const shim = join(home, 'data', 'brainatlas', 'bin', 'brainatlas');
  const run = (...args) =>
    spawnSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8', shell: false, timeout: 30000 });
  const json = (...args) => {
    const result = run(...args, '--json');
    return { result, value: JSON.parse(result.stdout) };
  };
  const init = (...args) => json('init', '--yes', '--vault', vault, '--agents', AGENTS, ...args);
  return { home, vault, shim, run, json, init };
}

const instructionFiles = (home) => [
  join(home, 'CLAUDE.md'),
  join(home, '.claude', 'skills', 'brainatlas', 'SKILL.md'),
  join(home, '.codex', 'AGENTS.md'),
  join(home, '.copilot', 'instructions', 'brainatlas.instructions.md'),
  join(home, 'GEMINI.md'),
  join(home, '.kiro', 'steering', 'brainatlas.md'),
];
const instructions = (home) => instructionFiles(home).filter((file) => !file.endsWith('SKILL.md'));
const configFile = (home) => join(home, 'config', 'brainatlas', 'config.json');
const agentFile = (home, agent) =>
  agent === 'claude-code' ? join(home, 'CLAUDE.md') : join(home, '.codex', 'AGENTS.md');
async function setCapture(home, capture) {
  const file = configFile(home);
  const config = JSON.parse(await readFile(file, 'utf8'));
  config.capture = capture;
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`);
}

test('init writes the default ask capture rule to every instruction file on both channels', async (t) => {
  for (const channel of ['mcp', 'cli']) {
    const f = await fixture(t);
    const { result } = f.init('--channel', channel);
    assert.equal(result.status, 0, result.stderr);
    for (const file of instructions(f.home))
      assert.ok((await readFile(file, 'utf8')).includes(`${ask} ${save(channel, f.shim)}`), file);
  }
});

test('init --capture auto writes the auto rule and the skill save sentence', async (t) => {
  const f = await fixture(t);
  const { result } = f.init('--channel', 'cli', '--capture', 'auto');
  assert.equal(result.status, 0, result.stderr);
  for (const file of instructions(f.home))
    assert.ok((await readFile(file, 'utf8')).includes(`${auto} ${save('cli', f.shim)}`), file);
  assert.ok(
    (await readFile(join(f.home, '.claude', 'skills', 'brainatlas', 'SKILL.md'), 'utf8')).includes(
      'Save verified, reusable findings at the end of the task and tell the user in one line what you saved.'
    )
  );
});

test('config set capture rewrites installed agents and reports refreshed', async (t) => {
  const f = await fixture(t);
  assert.equal(f.init('--channel', 'cli').result.status, 0);
  const { result, value } = f.json('config', 'set', 'capture', 'auto');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(value.refreshed, AGENTS.split(','));
  for (const file of instructions(f.home))
    assert.ok((await readFile(file, 'utf8')).includes(`${auto} ${save('cli', f.shim)}`), file);
  assert.ok(
    (await readFile(join(f.home, '.claude', 'skills', 'brainatlas', 'SKILL.md'), 'utf8')).includes(
      'Save verified, reusable findings at the end of the task and tell the user in one line what you saved.'
    )
  );
});

test('codex rewrites its managed block when capture mode changes', async (t) => {
  for (const channel of ['mcp', 'cli']) {
    const f = await fixture(t);
    const init = f.json(
      'init',
      '--yes',
      '--vault',
      f.vault,
      '--agents',
      'codex',
      '--channel',
      channel,
      '--capture',
      'auto'
    );
    assert.equal(init.result.status, 0, init.result.stderr);
    const file = join(f.home, '.codex', 'AGENTS.md');
    assert.ok((await readFile(file, 'utf8')).includes(`${auto} ${save(channel, f.shim)}`));
    const { result } = f.json('config', 'set', 'capture', 'ask');
    assert.equal(result.status, 0, result.stderr);
    const text = await readFile(file, 'utf8');
    assert.ok(text.includes(`${ask} ${save(channel, f.shim)}`));
    assert.ok(!text.includes(auto));
  }
});

test('capture mode change leaves no adapter out of date', async (t) => {
  for (const channel of ['mcp', 'cli']) {
    const f = await fixture(t);
    assert.equal(f.init('--channel', channel, '--capture', 'auto').result.status, 0);
    assert.equal(f.json('config', 'set', 'capture', 'ask').result.status, 0);
    const { value } = f.json('doctor');
    assert.deepEqual(
      value.warnings.filter((warning) => warning.includes('out of date')),
      []
    );
  }
});

test('config set capture reports agents whose instructions could not be refreshed', async (t) => {
  const f = await fixture(t);
  assert.equal(f.init('--channel', 'cli').result.status, 0);
  const file = join(f.home, 'CLAUDE.md');
  await writeFile(file, (await readFile(file, 'utf8')).replace(ask, `${ask} edited`));
  const { result, value } = f.json('config', 'set', 'capture', 'auto');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(value.refreshFailed, [{ agent: 'claude-code', code: 'E_MANAGED_BLOCK_EDITED' }]);
  assert.ok(value.refreshed.includes('codex'));
  assert.ok(!value.refreshed.includes('claude-code'));
  assert.match(
    result.stderr,
    /capture: claude-code instructions were not refreshed \(E_MANAGED_BLOCK_EDITED\); run brainatlas agent refresh claude-code\./
  );
});

test('invalid capture values are rejected', async (t) => {
  const f = await fixture(t);
  const init = f.init('--channel', 'mcp', '--capture', 'sometimes');
  assert.equal(init.result.status, 1);
  assert.equal(init.value.error.code, 'E_ARGUMENT');
  assert.equal(f.init('--channel', 'mcp').result.status, 0);
  const set = f.json('config', 'set', 'capture', 'sometimes');
  assert.equal(set.result.status, 1);
  assert.equal(set.value.error.code, 'E_CONFIG_INVALID');
});

test('a manual capture change stays managed: uninstall succeeds and doctor reports out of date', async (t) => {
  for (const agent of ['claude-code', 'codex'])
    for (const channel of ['mcp', 'cli']) {
      const f = await fixture(t);
      const init = f.json(
        'init',
        '--yes',
        '--vault',
        f.vault,
        '--agents',
        agent,
        '--channel',
        channel,
        '--capture',
        'auto'
      );
      assert.equal(init.result.status, 0, init.result.stderr);
      await setCapture(f.home, 'ask');
      const doctor = f.json('doctor');
      assert.ok(
        doctor.value.warnings.some((warning) => warning.includes(`${agent} adapter files are out of date`)),
        `${agent}/${channel}: ${doctor.value.warnings.join(' | ')}`
      );
      const removed = f.json('uninstall');
      assert.equal(removed.result.status, 0, `${agent}/${channel}: ${removed.result.stderr}`);
    }
});

test('a read-only switch after a writable cli install refreshes the block and uninstalls', async (t) => {
  for (const agent of ['claude-code', 'codex']) {
    const f = await fixture(t);
    const init = f.json(
      'init',
      '--yes',
      '--vault',
      f.vault,
      '--agents',
      agent,
      '--channel',
      'cli',
      '--capture',
      'auto'
    );
    assert.equal(init.result.status, 0, init.result.stderr);
    const file = configFile(f.home);
    const config = JSON.parse(await readFile(file, 'utf8'));
    config.readOnly = true;
    await writeFile(file, `${JSON.stringify(config, null, 2)}\n`);
    const refreshed = f.json('agent', 'refresh', agent, '--safe');
    assert.equal(refreshed.result.status, 0, `${agent}: ${refreshed.result.stderr}`);
    const text = await readFile(agentFile(f.home, agent), 'utf8');
    assert.ok(text.includes('These commands are read-only.'), agent);
    assert.ok(!text.includes(ask) && !text.includes(auto), agent);
    const removed = f.json('uninstall');
    assert.equal(removed.result.status, 0, `${agent}: ${removed.result.stderr}`);
  }
});

test('agent refresh --safe converts a mismatched capture block to the configured mode', async (t) => {
  for (const agent of ['claude-code', 'codex'])
    for (const channel of ['mcp', 'cli']) {
      const f = await fixture(t);
      const init = f.json(
        'init',
        '--yes',
        '--vault',
        f.vault,
        '--agents',
        agent,
        '--channel',
        channel,
        '--capture',
        'auto'
      );
      assert.equal(init.result.status, 0, init.result.stderr);
      await setCapture(f.home, 'ask');
      const refreshed = f.json('agent', 'refresh', agent, '--safe');
      assert.equal(refreshed.result.status, 0, refreshed.result.stderr);
      const text = await readFile(agentFile(f.home, agent), 'utf8');
      assert.ok(text.includes(`${ask} ${save(channel, f.shim)}`), `${agent}/${channel}`);
      assert.ok(!text.includes(auto), `${agent}/${channel}`);
    }
});
