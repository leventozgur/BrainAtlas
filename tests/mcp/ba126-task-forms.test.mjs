// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig } from '../../packages/core/src/config/index.mjs';
import { initVault } from '../../packages/core/src/vault/index.mjs';
import { callToolInProcess } from '../../packages/mcp/src/index.mjs';
import { EXPERIMENT_STATUSES, parseTasks } from '../../packages/mcp/src/planning.mjs';

const FILE = [
  '# PRJ-001 · Forms',
  '',
  'Status: idea',
  '',
  '## Goal',
  '',
  'Forms.',
  '',
  '### BA-10 · Yakın konulu negatifler — `idea`',
  '',
  'Body of BA-10.',
  '',
  '#### BA-59 · Kurulu sürümde hata — `done` (dal `exp/BA-59`)',
  'More body.',
  '',
  '```md',
  '### BA-999 · Fenced — `done`',
  '```',
  '',
  '## Evidence',
  '',
  '| ID | Durum | Öncelik | İş | Kanıt | Kabul |',
  '| --- | --- | --- | --- | --- | --- |',
  '| BA-124 | in_progress | yüksek | `brainatlas <komut> --help` | E1 | A1 |',
  '| BA-103 | ready | Performans: hook p50/p95 | Ön kayıtlı ölçütte |',
  '| BA-10 | done | duplicate | ignored |',
  '',
  '## Tasks',
  '',
  '- [ready] BA-2 · List task (2026-01-02)',
  '- [kept] BA-48A2 · Experiment task',
  '- [weird] BA-3 · Unknown status',
  '',
].join('\n');

test('parseTasks reads list, heading and table forms in file order and ignores fences and duplicates', () => {
  assert.deepEqual(EXPERIMENT_STATUSES, ['kept', 'discarded', 'approved']);
  assert.deepEqual(parseTasks(FILE), [
    { id: 'BA-10', status: 'idea', title: 'Yakın konulu negatifler', date: null, form: 'heading', line: 9 },
    {
      id: 'BA-59',
      status: 'done',
      title: 'Kurulu sürümde hata',
      date: null,
      form: 'heading',
      line: 13,
    },
    {
      id: 'BA-124',
      status: 'in_progress',
      title: '`brainatlas <komut> --help`',
      date: null,
      form: 'table',
      line: 24,
    },
    {
      id: 'BA-103',
      status: 'ready',
      title: 'Ön kayıtlı ölçütte',
      date: null,
      form: 'table',
      line: 25,
    },
    { id: 'BA-2', status: 'ready', title: 'List task', date: '2026-01-02', form: 'list', line: 30 },
    { id: 'BA-48A2', status: 'kept', title: 'Experiment task', date: null, form: 'list', line: 31 },
  ]);
  assert.deepEqual(parseTasks('### BA-10 · No status mark — plain\n'), []);
  assert.deepEqual(parseTasks('### ba-10 · Bad id — `done`\n'), []);
});

test('fenced code follows CommonMark: same character, opening length and no info on the close', () => {
  const text = [
    '````md',
    '### BA-1 · Four tick block — `done`',
    '```',
    '### BA-2 · Three ticks do not close — `done`',
    '```md',
    '### BA-3 · Info on a fence line does not close — `done`',
    '````',
    '### BA-4 · After the block — `ready`',
    '',
    '  ```',
    '### BA-5 · Inside an indented fence — `done`',
    '  ```',
    '',
    '### BA-6 · After the indented fence — `done`',
    '',
    '```x`y',
    '### BA-7 · Backtick in info is not a fence — `done`',
    '',
  ].join('\n');
  assert.deepEqual(parseTasks(text), [
    { id: 'BA-4', status: 'ready', title: 'After the block', date: null, form: 'heading', line: 8 },
    { id: 'BA-6', status: 'done', title: 'After the indented fence', date: null, form: 'heading', line: 14 },
    { id: 'BA-7', status: 'done', title: 'Backtick in info is not a fence', date: null, form: 'heading', line: 17 },
  ]);
});

test('plan_read with task returns one block and its whole-file hash', async (t) => {
  const f = await fixture(t);
  const heading = await f.ok('plan_read', { project: 'forms', task: 'BA-10' });
  assert.equal(heading.task.form, 'heading');
  assert.equal(heading.content, '### BA-10 · Yakın konulu negatifler — `idea`\n\nBody of BA-10.');
  assert.equal(heading.truncated, false);
  assert.equal(heading.tasks, undefined);
  assert.equal(heading.sha256.length, 64);

  const table = await f.ok('plan_read', { project: 'forms', task: 'BA-124' });
  assert.equal(table.task.form, 'table');
  assert.equal(table.content, '| BA-124 | in_progress | yüksek | `brainatlas <komut> --help` | E1 | A1 |');

  const list = await f.ok('plan_read', { project: 'forms', task: 'BA-2' });
  assert.equal(list.task.form, 'list');
  assert.equal(list.content, '- [ready] BA-2 · List task (2026-01-02)');

  const cut = await f.ok('plan_read', { project: 'forms', task: 'BA-10', maxChars: 5 });
  assert.equal(cut.content.length <= 5, true);
  assert.equal(cut.truncated, true);

  assert.equal(
    await f.fail('plan_read', { project: 'forms', task: 'BA-404' }),
    'E_NOT_FOUND: Task BA-404 is not in planning/projects/forms.md.'
  );
  assert.match(await f.fail('plan_read', { project: 'forms', task: 'ba-10' }), /^E_ARGUMENT: /);
  assert.match(await f.fail('plan_read', { task: 'BA-10' }), /^E_ARGUMENT: /);
});

test('set_status rewrites exactly the heading backtick span, the table word or the list line', async (t) => {
  const f = await fixture(t);
  await f.ok('plan_update', { op: 'set_status', project: 'forms', task: 'BA-59', status: 'kept' });
  let text = await readFile(join(f.projectDir, 'forms.md'), 'utf8');
  assert.ok(text.includes('#### BA-59 · Kurulu sürümde hata — `kept` (dal `exp/BA-59`)'));
  assert.ok(text.includes('### BA-10 · Yakın konulu negatifler — `idea`'));

  await f.ok('plan_update', { op: 'set_status', project: 'forms', task: 'BA-124', status: 'done' });
  text = await readFile(join(f.projectDir, 'forms.md'), 'utf8');
  assert.ok(text.includes('| BA-124 | done | yüksek | `brainatlas <komut> --help` | E1 | A1 |'));

  await f.ok('plan_update', { op: 'set_status', project: 'forms', task: 'BA-48A2', status: 'discarded' });
  text = await readFile(join(f.projectDir, 'forms.md'), 'utf8');
  assert.ok(text.includes('- [discarded] BA-48A2 · Experiment task'));
  assert.ok(text.includes('- [ready] BA-2 · List task (2026-01-02)'));

  assert.match(await f.fail('plan_update', { op: 'set_status', project: 'forms', status: 'kept' }), /^E_ARGUMENT: /);
  assert.match(
    await f.fail('plan_update', { op: 'set_status', project: 'forms', task: 'BA-', status: 'done' }),
    /^E_ARGUMENT: /
  );
});

test('set_status preserves CRLF and edits only the first occurrence of an id', async (t) => {
  const f = await fixture(t);
  const crlf = [
    '# PRJ-001 · Forms',
    '',
    '### BA-1 · First — `idea`',
    '',
    '## Tasks',
    '',
    '- [done] BA-1 · Second',
    '',
  ].join('\r\n');
  await writeFile(join(f.projectDir, 'forms.md'), crlf);
  await f.ok('plan_update', { op: 'set_status', project: 'forms', task: 'BA-1', status: 'ready' });
  assert.equal(
    await readFile(join(f.projectDir, 'forms.md'), 'utf8'),
    crlf.replace('### BA-1 · First — `idea`', '### BA-1 · First — `ready`')
  );
});

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'ba126-task-forms-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const vault = join(base, 'vault');
  await mkdir(home, { recursive: true });
  await initVault(vault);
  const config = defaultConfig('lite');
  config.vault.path = vault;
  const options = {
    config,
    paths: { vaultDir: vault, stateDir: join(home, 'state') },
    env: { HOME: home, BRAINATLAS_PLATFORM: 'linux' },
  };
  const projectDir = join(vault, 'planning', 'projects');
  await mkdir(projectDir, { recursive: true });
  await writeFile(
    join(vault, 'planning', 'backlog.md'),
    '# Project Backlog\n\n## Projects\n\n| ID | Project | Purpose (one line) | Priority | Status (mirror) | Project file |\n| --- | --- | --- | --- | --- | --- |\n| PRJ-001 | Forms | Forms | — | idea | [projects/forms.md](projects/forms.md) |\n'
  );
  await writeFile(join(projectDir, 'forms.md'), FILE);
  const call = async (name, args = {}) => callToolInProcess(options, name, args);
  const ok = async (name, args = {}) => {
    const result = await call(name, args);
    assert.equal(result.isError, false, result.text);
    return JSON.parse(result.text);
  };
  const fail = async (name, args = {}) => {
    const result = await call(name, args);
    assert.equal(result.isError, true, result.text);
    return result.text;
  };
  return { base, home, vault, projectDir, ok, fail };
}
