// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { atomicWriteFile, ensurePrivateDir } from '../util/index.mjs';
import { readOptional, readOptionalSync } from './index.mjs';
import { OWNED_SEED } from './owned-seed.mjs';

const MAX_RECORDED = 16;
const ABSOLUTE_START = String.raw`(?:/|[A-Za-z]:)`;
const QUOTED_SHIM = new RegExp(String.raw`"${ABSOLUTE_START}(?:[^"\\\n]|\\.)*(?:/|\\\\)brainatlas"(?= wiki\b)`, 'g');
const SEP4 = String.raw`(?:/|\\{4})`;
const INNER_PATH = String.raw`${ABSOLUTE_START}(?:[^"\\\n]|\\{4})*`;
const HOOK_COMMAND = new RegExp(
  String.raw`("command": )"\\"${INNER_PATH}${SEP4}node(?:js)?(?:\.exe)?\\" \\"${INNER_PATH}${SEP4}brainatlas\\" hook copilot session-start"`,
  'g'
);
const DIGEST_LINE = /<!-- brainatlas:sha256:[a-f0-9]{64} -->/g;

export function sha256Text(text) {
  return createHash('sha256').update(text).digest('hex');
}

export function normalizeOwned(text) {
  return text
    .replace(QUOTED_SHIM, '"{shim}"')
    .replace(HOOK_COMMAND, '$1"{command}"')
    .replace(DIGEST_LINE, '<!-- brainatlas:sha256:{digest} -->');
}

export function ownedRecordPath(stateDir, adapterId) {
  return join(stateDir, 'adapters', adapterId, 'owned.json');
}

function parseRecord(text) {
  if (text === null) return {};
  try {
    const value = JSON.parse(text);
    const files = value?.version === 1 && value.files && typeof value.files === 'object' ? value.files : {};
    return Object.fromEntries(
      Object.entries(files).filter(
        ([, hashes]) => Array.isArray(hashes) && hashes.every((hash) => typeof hash === 'string')
      )
    );
  } catch {
    return {};
  }
}

export function readOwnedSync(stateDir, adapterId) {
  return parseRecord(readOptionalSync(ownedRecordPath(stateDir, adapterId)));
}

/** @param {string} text @param {{kind?: string, file?: string, recorded?: Record<string, string[]>, seed?: Record<string, Array<{sha256: string}>>}} [options] */
export function isOwnedText(text, { kind, file, recorded = {}, seed = OWNED_SEED } = {}) {
  if (typeof text !== 'string') return false;
  if ((recorded[file] ?? []).includes(sha256Text(text))) return true;
  const normalized = sha256Text(normalizeOwned(text));
  return (seed[kind] ?? []).some((entry) => entry.sha256 === normalized);
}

export async function recordOwned(stateDir, adapterId, file, text) {
  const record = ownedRecordPath(stateDir, adapterId);
  const files = parseRecord(await readOptional(record));
  const hash = sha256Text(text);
  files[file] = [...(files[file] ?? []).filter((item) => item !== hash), hash].slice(-MAX_RECORDED);
  await ensurePrivateDir(join(stateDir, 'adapters', adapterId), { root: stateDir });
  await atomicWriteFile(record, `${JSON.stringify({ version: 1, files })}\n`, { mode: 0o600 });
}

export async function forgetOwned(stateDir, adapterId, file) {
  const record = ownedRecordPath(stateDir, adapterId);
  const files = parseRecord(await readOptional(record));
  if (!Object.hasOwn(files, file)) return;
  delete files[file];
  await atomicWriteFile(record, `${JSON.stringify({ version: 1, files })}\n`, { mode: 0o600 });
}
