// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { OPERATIONS, PAGE_TYPES, parseFrontmatter } from '../../packages/core/src/index.mjs';
import { PROJECT_STATUSES, TASK_STATUSES } from '../../packages/mcp/src/planning.mjs';
import { cleanEnv } from './clean-env.mjs';

const BIN = resolve('packages/cli/bin/brainatlas.mjs');
const TYPE_LIST = /<((?:[a-z]+\|)+[a-z]+)>/u;

async function usage(t, command) {
  const base = await mkdtemp(join(tmpdir(), 'ba113-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  await mkdir(home, { recursive: true });
  const result = spawnSync(process.execPath, [BIN, 'help', command, '--json'], {
    encoding: 'utf8',
    env: cleanEnv({ HOME: home, XDG_CONFIG_HOME: join(base, 'xdg-config'), XDG_STATE_HOME: join(base, 'xdg-state') }),
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).usage;
}

const docsUsage = async (file) => {
  const text = await readFile(resolve(file), 'utf8');
  return text.match(/```text\n(brainatlas [^\n]+)\n```/u)[1];
};

const createTypes = (text) => text.match(TYPE_LIST)[1].split('|');

test('the page types are the five the implementation accepts', () => {
  assert.deepEqual([...PAGE_TYPES], ['entity', 'concept', 'source', 'summary', 'query']);
});

test('wiki help, the catalog and wiki-cli.md list the same page types for create', async (t) => {
  const help = await usage(t, 'wiki');
  const catalog = OPERATIONS.find(({ tool }) => tool === 'wiki_create').cli;
  const docs = await readFile(resolve('docs/user/wiki-cli.md'), 'utf8');
  assert.deepEqual(createTypes(help), PAGE_TYPES);
  assert.deepEqual(createTypes(catalog), PAGE_TYPES);
  const row = docs.split('\n').find((line) => line.startsWith('| `create '));
  assert.deepEqual(createTypes(row.replaceAll('\\|', '|')), PAGE_TYPES);
  assert.deepEqual(createTypes((await docsUsage('docs/user/wiki-cli.md')).replaceAll('\\|', '|')), PAGE_TYPES);
});

test('every wiki template exists for each page type and declares that type', async () => {
  for (const type of PAGE_TYPES) {
    const parsed = parseFrontmatter(await readFile(resolve(`templates/pages/${type}.md`), 'utf8'));
    assert.equal(parsed.data.type, type);
  }
});

test('the wiki and plan usage lines in help equal the usage lines in the docs', async (t) => {
  assert.equal(await usage(t, 'wiki'), await docsUsage('docs/user/wiki-cli.md'));
  assert.equal(await usage(t, 'plan'), await docsUsage('docs/user/planning.md'));
});

test('help names every catalog subcommand', async (t) => {
  for (const group of ['wiki', 'plan']) {
    const help = await usage(t, group);
    for (const { cli } of OPERATIONS.filter(({ cli: c }) => c.startsWith(`${group} `))) {
      for (const word of cli.split(' ')[1].split('|'))
        assert.ok(help.includes(word), `${group} help is missing ${word}`);
    }
  }
});

test('planning.md lists the statuses the implementation validates', async () => {
  const docs = await readFile(resolve('docs/user/planning.md'), 'utf8');
  const line = docs.split('\n').find((row) => row.startsWith('Project statuses are'));
  const found = [...line.matchAll(/`([a-z_]+)`/gu)].map((match) => match[1]);
  assert.deepEqual(found.slice(0, PROJECT_STATUSES.length), PROJECT_STATUSES);
  assert.deepEqual(
    TASK_STATUSES.filter((status) => !PROJECT_STATUSES.includes(status)),
    found.slice(PROJECT_STATUSES.length)
  );
});

test('the rendered Claude Code skill lists the catalog page types for create', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'ba113-skill-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const shimPath = join(base, 'bin', 'brainatlas');
  await mkdir(home, { recursive: true });
  await mkdir(dirname(shimPath), { recursive: true });
  await writeFile(shimPath, 'shim');
  const { plan } = await import('../../packages/adapters/claude-code/src/index.mjs');
  const skill = plan({
    env: { HOME: home },
    platform: 'linux',
    scope: 'global',
    nodePath: '/opt/node',
    shimPath,
    config: { channel: 'cli' },
    paths: { stateDir: join(base, 'state') },
  }).changes.find(({ file }) => file.endsWith('SKILL.md')).after;
  const line = skill.split('\n').find((row) => row.includes(' wiki create '));
  assert.deepEqual(createTypes(line), PAGE_TYPES);
});
