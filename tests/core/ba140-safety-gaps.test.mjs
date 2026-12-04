// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { scanText, scanPath, redact } from '../../packages/core/src/safety/index.mjs';

const ids = (text) => scanText(text).map((finding) => finding.ruleId);
const hasRule = (text, id) => ids(text).includes(id);

test('azure-ad-client-secret flags bare Entra client secrets of the expected shape', () => {
  const secret = 'abc8Q~Zq3Wx9Lm2Rp7Vc5Tn1Hy4Bn8Kd6Fs0Ge';
  const prefix = 'abc8Q~';
  assert.ok(hasRule(`entra ${secret}`, 'azure-ad-client-secret'));
  assert.equal(redact(`entra ${secret}`), 'entra [REDACTED:azure-ad-client-secret]');
  assert.ok(hasRule(`${prefix}${'A'.repeat(31)}`, 'azure-ad-client-secret'), '31 characters after Q~');
  assert.ok(hasRule(`${prefix}${'A'.repeat(34)}`, 'azure-ad-client-secret'), '34 characters after Q~');
  for (const text of [
    'v8Q~x',
    'Q~',
    `${prefix}${'A'.repeat(20)}`,
    `${prefix}${'A'.repeat(30)}`,
    `${prefix}${'A'.repeat(35)}`,
    `x${prefix}${'A'.repeat(31)}`,
    `${prefix}${'A'.repeat(34)}-`,
    `abc8X~${'A'.repeat(34)}`,
  ]) {
    assert.equal(hasRule(text, 'azure-ad-client-secret'), false, text);
  }
});

test('pass is a secret key only with a strong value and never password/passed/compass/bypass', () => {
  assert.ok(hasRule('pass: Xk9mQ2vL8nR4tY', 'secret-assignment'));
  assert.ok(hasRule('DB_PASS: Abc12345', 'secret-assignment'));
  assert.ok(hasRule('secret_pass: abc1', 'secret-assignment'), 'explicit secret key keeps old rule');
  assert.ok(hasRule('password_pass: abc1', 'secret-assignment'), 'explicit password key keeps old rule');
  assert.ok(
    hasRule('token_pass: abcdefghijklmnop12', 'high-entropy-assignment'),
    'composite token_pass keeps the old high-entropy path'
  );
  assert.equal(
    hasRule('token_pass: abcdefghijklmnopqrstuvwx', 'secret-assignment') ||
      hasRule('token_pass: abcdefghijklmnopqrstuvwx', 'high-entropy-assignment'),
    false,
    'composite token_pass without a digit keeps the old behaviour'
  );
  assert.equal(hasRule('token_pass: Abc12345', 'secret-assignment'), false, 'composite token_pass keeps old behaviour');
  assert.equal(
    hasRule('api_key_pass: ${API_KEY}', 'secret-assignment'),
    false,
    'composite api_key_pass keeps old behaviour'
  );
  for (const text of [
    'pass: true',
    'pass: yes',
    'pass: changeme',
    'pass: <your-pass>',
    'pass: xxxxxxxxxx',
    'pass: ${PASSWORD}',
    'pass: 12345678',
    'passed: Abc12345',
    'compass: Abc12345',
    'bypass: Abc12345',
  ]) {
    assert.equal(hasRule(text, 'secret-assignment'), false, text);
  }
});

test('prose password is <value> is flagged without the trailing period', () => {
  assert.ok(hasRule('password is hunter2hunter2', 'secret-assignment'));
  assert.ok(hasRule('The passphrase is correct7horse9battery.', 'secret-assignment'));
  assert.ok(hasRule('passwd is Abc12345', 'secret-assignment'));
  assert.ok(hasRule('ŞİFRE is Abc12345', 'secret-assignment'));
  assert.ok(hasRule('parola is Abc12345xyz', 'secret-assignment'));
  assert.ok(hasRule('sifre is Abc12345xyz', 'secret-assignment'));
  assert.ok(hasRule('şifre is Abc12345xyz', 'secret-assignment'));
  assert.ok(hasRule('password is\nAbc12345xyz', 'secret-assignment'), 'newline after is');
  assert.equal(redact('The passphrase is correct7horse9battery.'), 'The passphrase is [REDACTED:secret-assignment].');
  const finding = scanText('The passphrase is correct7horse9battery.').find((f) => f.ruleId === 'secret-assignment');
  assert.equal('The passphrase is correct7horse9battery.'.slice(finding.start, finding.end), 'correct7horse9battery');
  for (const text of [
    'password is required',
    'password is stored in the vault',
    'password is 12345678',
    'password is <redacted>',
    'password is ${X}',
    'password is xxxxxxxxxx',
    'mypassword is hunter2hunter2',
    'passwords is hunter2hunter2',
  ]) {
    assert.equal(hasRule(text, 'secret-assignment'), false, text);
  }
});

test('deny globs cover kubeconfig, kube config, tfstate, kdbx, jks and local settings', () => {
  const cases = [
    {
      denied: ['kubeconfig', 'home/user/kubeconfig'],
      allowed: ['wiki/concepts/kubeconfig-notes.md', 'wiki/concepts/kubernetes-config-notes.md'],
    },
    {
      denied: ['.kube/config', 'home/user/.kube/config'],
      allowed: ['wiki/concepts/kube-config-notes.md'],
    },
    {
      denied: ['terraform.tfstate', 'infra/Prod.TFSTATE'],
      allowed: ['wiki/concepts/tfstate-explained.md'],
    },
    {
      denied: ['terraform.tfstate.backup'],
      allowed: ['wiki/concepts/tfstate-backup-notes.md'],
    },
    {
      denied: ['vault.kdbx', 'Prod.KDBX'],
      allowed: ['wiki/concepts/kdbx-notes.md'],
    },
    {
      denied: ['keystore.jks', 'App.JKS'],
      allowed: ['wiki/concepts/jks-notes.md'],
    },
    {
      denied: ['local.settings.json', 'api/local.settings.json'],
      allowed: ['wiki/concepts/local-settings-notes.md'],
    },
  ];
  for (const { denied, allowed } of cases) {
    for (const path of denied) assert.ok(scanPath(path).length, path);
    for (const path of allowed) assert.deepEqual(scanPath(path), [], path);
  }
});
