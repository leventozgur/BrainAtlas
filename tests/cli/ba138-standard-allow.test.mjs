// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defaultConfig } from '../../packages/core/src/config/index.mjs';
import { fingerprintSafetyFinding, scanText } from '../../packages/core/src/safety/index.mjs';
import { makeInstall, runCli } from '../helpers/ba108-release.mjs';

const SECRET = 'S-ALLOW-standard-29QaWsEdRfTg';
const PAGE = `---\ntitle: Work backlog\n---\nsecret: "${SECRET}"\n`;

test('standard migrate moves a planning page whose finding is allowed', async (t) => {
  const install = await makeInstall(t, { files: { 'wiki/concepts/work-backlog.md': PAGE } });
  const config = defaultConfig('lite');
  config.vault.path = install.vault;
  config.readOnly = false;
  const finding = scanText(PAGE).find((row) => row.ruleId === 'secret-assignment');
  assert.ok(finding, 'expected a secret-assignment finding');
  config.safety.allow = [fingerprintSafetyFinding('wiki/concepts/work-backlog.md', PAGE, finding)];
  await writeFile(join(install.base, 'config.json'), JSON.stringify(config));

  const plan = await runCli(install, ['standard', 'migrate', '--plan', '--json']);
  assert.equal(plan.status, 0, plan.stderr + plan.stdout);
  const step = JSON.parse(plan.stdout).steps.find((row) => row.kind === 'planning-page');
  assert.equal(step.path, 'wiki/concepts/work-backlog.md');

  const applied = await runCli(install, ['standard', 'migrate', '--apply', '--json']);
  assert.equal(applied.status, 0, applied.stderr + applied.stdout);
  await assert.rejects(stat(join(install.vault, 'wiki/concepts/work-backlog.md')));
  assert.equal(await readFile(join(install.vault, 'planning/projects/work-backlog.md'), 'utf8'), PAGE);
});
