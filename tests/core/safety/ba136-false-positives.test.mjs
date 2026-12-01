// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { scanText } from '../../../packages/core/src/safety/index.mjs';

const ids = (text) => scanText(text).map((finding) => finding.ruleId);

test('literal Markdown values do not produce assignment or query findings', () => {
  for (const text of [
    '`safety.secretFilter: false`',
    'secret: "false"',
    'password: true',
    'token: null',
    'sifre: `off`',
    'parola: "undefined"',
    'api_key: ""',
    'token: "`"',
    'https://example.test/?sifre=`',
    'https://example.test/?parola=true',
    'https://example.test/?api_key=none',
  ]) {
    assert.deepEqual(scanText(text), [], text);
  }
});

test('findings point at the trimmed value', () => {
  const text = 'api_key: `Zq4v9pL3sT7bN2xR8mW5`';
  const [finding] = scanText(text);
  assert.equal(finding.ruleId, 'high-entropy-assignment');
  assert.equal(text.slice(finding.start, finding.end), 'Zq4v9pL3sT7bN2xR8mW5');
  const query = 'https://example.test/?sifre=Ab3dE5fG7hJ9kL2mN4pQ6rS8';
  const [found] = scanText(query);
  assert.equal(found.ruleId, 'secret-assignment');
  assert.equal(query.slice(found.start, found.end), 'Ab3dE5fG7hJ9kL2mN4pQ6rS8');
});

test('real assignment and query secrets are still findings', () => {
  assert.ok(ids('password="synthetic pass phrase"').includes('secret-assignment'));
  assert.ok(ids('client_secret: f4keSecret123').includes('secret-assignment'));
  assert.ok(ids('api_key=Zq4v9pL3sT7bN2xR8mW5').includes('high-entropy-assignment'));
  assert.ok(ids('https://host.test/?sifre=Ab3dE5fG7hJ9kL2mN4pQ6rS8').includes('secret-assignment'));
});
