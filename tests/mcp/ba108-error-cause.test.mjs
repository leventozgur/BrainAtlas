// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  ERROR_LOG_LIMIT,
  causeText,
  failureText,
  recordUnexpected,
  releaseRoot,
  safeCause,
  safeFrames,
} from '../../packages/core/src/errors/index.mjs';
import { defaultConfig } from '../../packages/core/src/config/index.mjs';
import { initVault } from '../../packages/core/src/vault/index.mjs';
import { callToolInProcess } from '../../packages/mcp/src/index.mjs';
import { makeInstall, nodeFlags, runCli } from '../helpers/ba108-release.mjs';

const PAGE = '---\ntype: concept\ntitle: Private\n---\nPrivateBodyMarker\n';
const GENERIC = 'E_MCP_OPERATION: operation failed (cause: ENOENT, syscall: open, path: templates/pages/concept.md).';

function sysError(code, syscall, path) {
  return Object.assign(new Error(`${code}: ${syscall} '${path}'`), { code, syscall, path });
}

async function stdioCall(install, name, args, env = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [...nodeFlags, join(install.release, 'packages/mcp/bin/brainatlas-mcp.mjs')],
    cwd: install.base,
    env: { ...install.env, ...env },
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', (chunk) => (stderr += chunk));
  const client = new Client({ name: 'ba108', version: '1.0.0' });
  try {
    await client.connect(transport);
    const result = await client.callTool({ name, arguments: args });
    return { result, stderr };
  } finally {
    await client.close();
  }
}

test('safeCause keeps the code, syscall and a path relative to a known root', async () => {
  const roots = { vault: '/data/vault', release: '/opt/rel', state: '/data/state' };
  assert.deepEqual(safeCause(sysError('ENOENT', 'open', '/opt/rel/templates/entity.md'), roots), {
    code: 'ENOENT',
    syscall: 'open',
    path: 'templates/entity.md',
  });
  assert.equal(safeCause(sysError('EACCES', 'open', '/data/vault/wiki/a.md'), roots).path, 'wiki/a.md');
  assert.equal(safeCause(sysError('EPERM', 'rename', '/data/state/x/y.json'), roots).path, 'state/x/y.json');
  assert.equal(
    causeText(safeCause(sysError('ENOENT', 'open', '/opt/rel/templates/entity.md'), roots)),
    'cause: ENOENT, syscall: open, path: templates/entity.md'
  );
});

test('a path outside every root is omitted', () => {
  const roots = { vault: '/data/vault', release: '/opt/rel', state: '/data/state' };
  for (const path of ['/etc/hosts', '/data/vault/../secret', '/data/vault', 'relative/path.md', undefined]) {
    const cause = safeCause(sysError('ENOENT', 'open', path), roots);
    assert.equal(Object.hasOwn(cause, 'path'), false, String(path));
  }
  assert.equal(
    failureText(safeCause(sysError('ENOENT', 'open', '/etc/hosts'), roots)),
    'E_MCP_OPERATION: operation failed (cause: ENOENT, syscall: open).'
  );
});

test('errors that are not system errors report only a built-in constructor name', () => {
  assert.equal(
    failureText(safeCause(new TypeError('secret value in a message'), {})),
    'E_MCP_OPERATION: operation failed (cause: TypeError).'
  );
  assert.equal(failureText(safeCause(new Error('x'), {})), 'E_MCP_OPERATION: operation failed (cause: Error).');
  class Custom extends Error {}
  assert.equal(failureText(safeCause(new Custom('x'), {})), 'E_MCP_OPERATION: operation failed.');
  assert.equal(failureText(safeCause('text', {})), 'E_MCP_OPERATION: operation failed.');
});

test('stack frames are file:line relative to the release root and carry no message', () => {
  const frames = safeFrames(new Error('top secret message'));
  assert.ok(frames.length > 0 && frames.length <= 8);
  const root = releaseRoot();
  for (const frame of frames) {
    assert.match(frame, /^[\w@./-]+:\d+$/u);
    assert.ok(!frame.includes(root));
    assert.ok(!frame.includes('secret'));
  }
});

test('known error texts stay unchanged through the MCP handler', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'ba108-known-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const vault = join(base, 'vault');
  await initVault(vault);
  const config = defaultConfig('lite');
  config.vault.path = vault;
  config.readOnly = false;
  const options = {
    config,
    paths: { vaultDir: vault, stateDir: join(base, 'state') },
    env: { HOME: base, BRAINATLAS_PLATFORM: 'linux' },
  };
  const secret = await callToolInProcess(options, 'wiki_write_page', {
    path: 'concepts/s.md',
    content: `---\ntype: concept\ntitle: S\n---\n${['AKIA', 'IOSFODNN7EXAMPLE'].join('')}\n`,
  });
  assert.equal(secret.text, 'E_SECRET_DETECTED: write refused because secret-like content was detected.');
  const escape = await callToolInProcess(options, 'wiki_read_page', { path: '../outside.md' });
  assert.equal(escape.text, 'E_PATH_ESCAPE: path is outside the Wiki.');
  await assert.rejects(stat(join(base, 'state', 'errors.log')), { code: 'ENOENT' });
});

test('an EISDIR failure through the in-process handler carries the cause and is logged', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'ba108-eisdir-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const vault = join(base, 'vault');
  await initVault(vault);
  await rm(join(vault, 'wiki', 'index.md'), { force: true });
  await mkdir(join(vault, 'wiki', 'index.md'));
  await mkdir(join(vault, 'wiki', 'concepts'), { recursive: true });
  await writeFile(join(vault, 'wiki', 'concepts', 'p.md'), PAGE);
  const config = defaultConfig('lite');
  config.vault.path = vault;
  config.readOnly = false;
  const stateDir = join(base, 'state');
  const options = { config, paths: { vaultDir: vault, stateDir }, env: { HOME: base, BRAINATLAS_PLATFORM: 'linux' } };
  const result = await callToolInProcess(options, 'wiki_update_index', {});
  assert.equal(result.isError, true);
  assert.match(result.text, /^E_MCP_OPERATION: operation failed \(cause: EISDIR, syscall: read\)\.$/u);
  assert.equal(result.cause.code, 'EISDIR');
  assert.ok(!result.text.includes(base));
  assert.ok(!result.text.includes('PrivateBodyMarker'));
  const lines = (await readFile(join(stateDir, 'errors.log'), 'utf8')).trim().split('\n');
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).operation, 'wiki_update_index');
});

test('a missing template surfaces as ENOENT with a relative path over MCP stdio', async (t) => {
  const install = await makeInstall(t, {
    removeTemplates: ['pages/concept.md'],
    files: { 'wiki/concepts/p.md': PAGE },
  });
  const { result } = await stdioCall(install, 'wiki_create', { type: 'concept', name: 'Fresh' });
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, GENERIC);
  assert.deepEqual(result.structuredContent.error.cause, {
    code: 'ENOENT',
    syscall: 'open',
    path: 'templates/pages/concept.md',
  });
  const wire = JSON.stringify(result);
  for (const secret of [install.base, install.home, install.vault, install.release, 'PrivateBodyMarker'])
    assert.ok(!wire.includes(secret), secret);
});

test('the wiki and plan CLI show the cause in text and JSON without absolute paths', async (t) => {
  const install = await makeInstall(t, {
    removeTemplates: ['pages/concept.md'],
    files: { 'wiki/concepts/p.md': PAGE },
  });
  const text = await runCli(install, ['wiki', 'create', 'concept', 'Fresh']);
  assert.equal(text.status, 1);
  assert.equal(text.stderr.trim(), GENERIC);
  const json = await runCli(install, ['wiki', 'create', 'concept', 'Fresh', '--json']);
  assert.equal(json.status, 1);
  assert.deepEqual(JSON.parse(json.stdout), {
    ok: false,
    error: {
      code: 'E_MCP_OPERATION',
      message: 'operation failed.',
      cause: { code: 'ENOENT', syscall: 'open', path: 'templates/pages/concept.md' },
    },
  });
  const plan = await runCli(install, ['plan', 'new', 'demo', '--title', 'Demo', '--purpose', 'Probe']);
  assert.equal(plan.status, 0, plan.stderr);
  const combined = [text, json].map((item) => item.stdout + item.stderr).join('\n');
  for (const secret of [install.base, install.home, install.vault, install.release, 'PrivateBodyMarker'])
    assert.ok(!combined.includes(secret), secret);
});

test('errors.log is private, one sanitised JSON line per error, and rotates at the limit', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'ba108-log-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const stateDir = join(base, 'state');
  await mkdir(stateDir);
  const context = { surface: 'cli', operation: 'wiki_create', stateDir, vault: join(base, 'vault'), env: {} };
  recordUnexpected(sysError('ENOENT', 'open', join(stateDir, 'a', 'b.json')), context);
  recordUnexpected(sysError('EACCES', 'open', join(base, 'elsewhere', 'c.md')), context);
  const file = join(stateDir, 'errors.log');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await stat(stateDir)).mode & 0o777, 0o700);
  const text = await readFile(file, 'utf8');
  assert.ok(!text.includes(base));
  const lines = text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(lines.length, 2);
  assert.deepEqual(Object.keys(lines[0]).sort(), [
    'code',
    'error',
    'frames',
    'operation',
    'path',
    'surface',
    'syscall',
    'ts',
    'version',
  ]);
  assert.equal(lines[0].path, 'state/a/b.json');
  assert.equal(lines[1].path, undefined);
  assert.ok(lines[0].frames.length <= 8);
  await writeFile(file, 'x'.repeat(ERROR_LOG_LIMIT + 1));
  recordUnexpected(sysError('EPERM', 'rename', join(stateDir, 'z')), context);
  assert.deepEqual((await readdir(stateDir)).sort(), ['errors.log', 'errors.log.1']);
  assert.equal((await readFile(`${file}.1`, 'utf8')).length, ERROR_LOG_LIMIT + 1);
  assert.equal((await readFile(file, 'utf8')).trim().split('\n').length, 1);
  assert.equal((await stat(`${file}.1`)).mode & 0o777, 0o600);
});

test('a logging failure never changes the result', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'ba108-nolog-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  await writeFile(join(base, 'state'), 'a file where the state directory should be');
  const cause = recordUnexpected(sysError('ENOENT', 'open', '/nowhere'), {
    stateDir: join(base, 'state'),
    surface: 'mcp',
    env: {},
  });
  assert.deepEqual(cause, { code: 'ENOENT', syscall: 'open' });
});

test('BRAINATLAS_DEBUG=1 writes the sanitised record to stderr and nothing extra to stdout', async (t) => {
  const install = await makeInstall(t, { removeTemplates: ['pages/concept.md'] });
  const quiet = await runCli(install, ['wiki', 'create', 'concept', 'Fresh', '--json']);
  assert.ok(!quiet.stderr.includes('"surface"'));
  const loud = await runCli(install, ['wiki', 'create', 'concept', 'Fresh', '--json'], {
    env: { BRAINATLAS_DEBUG: '1' },
  });
  assert.equal(loud.stdout, quiet.stdout);
  const record = loud.stderr
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line))[0];
  assert.equal(record.surface, 'cli');
  assert.equal(record.operation, 'wiki_create');
  assert.equal(record.code, 'ENOENT');
  assert.equal(record.path, 'templates/pages/concept.md');
  assert.ok(!loud.stderr.includes(install.base));
  const mcp = await stdioCall(install, 'wiki_create', { type: 'concept', name: 'Fresh' }, { BRAINATLAS_DEBUG: '1' });
  assert.equal(mcp.result.content[0].text, GENERIC);
  assert.match(mcp.stderr, /"surface":"mcp"/u);
  assert.ok(!mcp.stderr.includes(install.base));
});
