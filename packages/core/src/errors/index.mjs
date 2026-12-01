// SPDX-License-Identifier: MIT
import { appendFileSync, chmodSync, closeSync, openSync, realpathSync, renameSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { ensurePrivateDirSync, PRIVATE_FILE_MODE } from '../util/index.mjs';
import { packageRootFromUrl } from '../paths/index.mjs';
import { VERSION } from '../meta/index.mjs';

export const UNEXPECTED_CODE = 'E_MCP_OPERATION';
export const ERROR_LOG_NAME = 'errors.log';
export const ERROR_LOG_LIMIT = 256 * 1024;
const BUILTIN_NAMES = new Set(['TypeError', 'RangeError', 'SyntaxError', 'Error']);
const MAX_FRAMES = 8;

export function isSystemError(error) {
  return typeof error?.code === 'string' && /^E[A-Z0-9]+$/u.test(error.code);
}

export function isUnexpectedError(error) {
  if (isSystemError(error)) return true;
  if (typeof error?.code === 'string' && /^E_[A-Z0-9_]+$/u.test(error.code)) return false;
  return BUILTIN_NAMES.has(constructorName(error)) && constructorName(error) !== 'Error';
}

function constructorName(error) {
  const name = error?.constructor?.name;
  return typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(name) ? name : '';
}

export function releaseRoot() {
  try {
    return packageRootFromUrl(import.meta.url);
  } catch {
    return undefined;
  }
}

function rootVariants(root) {
  if (typeof root !== 'string' || !isAbsolute(root)) return [];
  const out = [root];
  try {
    const real = realpathSync(root);
    if (real !== root) out.push(real);
  } catch {
    out.push(root);
  }
  return out;
}

function hasControl(text) {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export function safePath(path, roots = {}) {
  if (typeof path !== 'string' || !isAbsolute(path)) return undefined;
  const candidates = [
    { prefix: '', dirs: rootVariants(roots.vault) },
    { prefix: '', dirs: rootVariants(roots.release ?? releaseRoot()) },
    { prefix: 'state/', dirs: rootVariants(roots.state) },
  ];
  let best;
  for (const { prefix, dirs } of candidates) {
    for (const dir of dirs) {
      const rel = relative(dir, path);
      if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) continue;
      if (best === undefined || dir.length > best.length)
        best = { length: dir.length, text: `${prefix}${rel.split(sep).join('/')}` };
    }
  }
  if (best === undefined || hasControl(best.text) || best.text.length > 240) return undefined;
  return best.text;
}

export function safeCause(error, roots = {}) {
  if (isSystemError(error)) {
    const cause = { code: error.code };
    if (typeof error.syscall === 'string' && /^[A-Za-z_]{1,32}$/u.test(error.syscall)) cause.syscall = error.syscall;
    const path = safePath(error.path, roots);
    if (path !== undefined) cause.path = path;
    return cause;
  }
  const name = constructorName(error);
  return BUILTIN_NAMES.has(name) ? { name } : null;
}

export function causeText(cause) {
  if (!cause) return '';
  if (typeof cause.code === 'string') {
    const parts = [`cause: ${cause.code}`];
    if (cause.syscall) parts.push(`syscall: ${cause.syscall}`);
    if (cause.path) parts.push(`path: ${cause.path}`);
    return parts.join(', ');
  }
  return typeof cause.name === 'string' ? `cause: ${cause.name}` : '';
}

export function failureMessage(cause) {
  const text = causeText(cause);
  return text ? `operation failed (${text}).` : 'operation failed.';
}

export function failureText(cause) {
  return `${UNEXPECTED_CODE}: ${failureMessage(cause)}`;
}

export function safeFrames(error, roots = {}) {
  const stack = typeof error?.stack === 'string' ? error.stack.split('\n') : [];
  const base = roots.release ?? releaseRoot();
  const dirs = rootVariants(base);
  const frames = [];
  for (const line of stack) {
    if (frames.length >= MAX_FRAMES) break;
    const match = /^\s+at\s+(?:.*?\()?(.+?):(\d+):\d+\)?\s*$/u.exec(line);
    if (!match) continue;
    let file = match[1];
    if (file.startsWith('file://')) {
      try {
        file = decodeURIComponent(new URL(file).pathname);
      } catch {
        continue;
      }
    }
    if (!isAbsolute(file)) continue;
    for (const dir of dirs) {
      const rel = relative(dir, file);
      if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) continue;
      frames.push(`${rel.split(sep).join('/')}:${match[2]}`);
      break;
    }
  }
  return frames;
}

function appendLog(stateDir, line) {
  if (!statSync(stateDir).isDirectory()) return;
  ensurePrivateDirSync(stateDir);
  const file = join(stateDir, ERROR_LOG_NAME);
  try {
    if (statSync(file).size > ERROR_LOG_LIMIT) renameSync(file, `${file}.1`);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const fd = openSync(file, 'a', PRIVATE_FILE_MODE);
  try {
    appendFileSync(fd, line);
    chmodSync(file, PRIVATE_FILE_MODE);
  } finally {
    closeSync(fd);
  }
}

export function recordUnexpected(error, context = {}) {
  const roots = { vault: context.vault, release: context.release, state: context.stateDir };
  const cause = safeCause(error, roots);
  try {
    const record = {
      ts: new Date().toISOString(),
      version: VERSION,
      surface: context.surface ?? 'mcp',
      operation: typeof context.operation === 'string' ? context.operation.slice(0, 80) : undefined,
      code: cause?.code ?? UNEXPECTED_CODE,
      syscall: cause?.syscall,
      path: cause?.path,
      error: constructorName(error) || undefined,
      frames: safeFrames(error, roots),
    };
    const line = `${JSON.stringify(record)}\n`;
    if (typeof context.stateDir === 'string' && isAbsolute(context.stateDir)) {
      try {
        appendLog(context.stateDir, line);
        // eslint-disable-next-line no-empty
      } catch {}
    }
    if (context.env?.BRAINATLAS_DEBUG === '1') {
      try {
        process.stderr.write(line);
        // eslint-disable-next-line no-empty
      } catch {}
    }
    // eslint-disable-next-line no-empty
  } catch {}
  return cause;
}
