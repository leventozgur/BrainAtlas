// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { makeInstall, runCli } from '../helpers/ba108-release.mjs';

const TODO = '---\ntitle: Todo Stuff\n---\nPrivateBodyMarker\n';

test('a standard migrate step failure carries the structured cause and never an absolute path', async (t) => {
  const install = await makeInstall(t, { removeTemplates: ['vault/project.md'], files: { 'wiki/todo.md': TODO } });
  const json = await runCli(install, ['standard', 'migrate', '--apply', '--json']);
  assert.equal(json.status, 1);
  const report = JSON.parse(json.stdout);
  assert.equal(report.error.step, 'planning-page:wiki/todo.md');
  assert.equal(report.error.code, 'E_MCP_OPERATION');
  assert.deepEqual(report.error.cause, { code: 'ENOENT', syscall: 'open', path: 'templates/vault/project.md' });
  assert.equal(report.error.rolledBack, true);
  for (const secret of [install.base, install.home, install.vault, install.release, 'PrivateBodyMarker'])
    assert.ok(!json.stdout.includes(secret), secret);
  const backups = join(install.vault, '.brainatlas', 'migrations');
  const [stamp] = await readdir(backups);
  const saved = await readFile(join(backups, stamp, 'report.json'), 'utf8');
  assert.deepEqual(JSON.parse(saved).error.cause, report.error.cause);
  const log = (await readFile(join(install.stateDir, 'errors.log'), 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(log.length, 1);
  assert.equal(log[0].surface, 'migrate');
  assert.equal(log[0].path, 'templates/vault/project.md');
});

test('the standard migrate text report names the cause', async (t) => {
  const install = await makeInstall(t, { removeTemplates: ['vault/project.md'], files: { 'wiki/todo.md': TODO } });
  const text = await runCli(install, ['standard', 'migrate', '--apply']);
  assert.match(
    text.stdout,
    /error: E_MCP_OPERATION at planning-page:wiki\/todo\.md \(cause: ENOENT, syscall: open, path: templates\/vault\/project\.md\)/u
  );
  assert.ok(!text.stdout.includes(install.base));
});
