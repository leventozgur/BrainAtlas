// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { BrainAtlasError, atomicWriteFile } from '../util/index.mjs';

const BEGIN = '<!-- brainatlas:begin -->';
const END = '<!-- brainatlas:end -->';

function fail(code, message) {
  throw new BrainAtlasError(code, message);
}
function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function isCli(ctx) {
  return ctx?.config?.channel === 'cli';
}
export function quote(value) {
  return `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}
const CAPTURE_RULES = Object.freeze({
  ask: 'BrainAtlas capture: when a task produces a verified, durable, reusable finding (a decision, fix, convention or how a tool behaves), end your reply by offering to save it to BrainAtlas in one short question, and save it only if the user agrees.',
  auto: 'BrainAtlas capture: when a task produces a verified, durable, reusable finding (a decision, fix, convention or how a tool behaves), save it to BrainAtlas at the end of the task and tell the user in one line what you saved.',
});
const SAVE_MCP =
  'Save with the BrainAtlas MCP tools: wiki_create for a new page, wiki_update_page for an existing page.';
const saveCli = (shim) => `Save with "${shim} wiki write <path>" (page on stdin), then "${shim} wiki reindex".`;
/** @param {{mode?: string, channel?: string, shimPath?: string}} [options] @returns {string} */
export function capturePolicy({ mode, channel, shimPath } = {}) {
  const rule = CAPTURE_RULES[mode === 'auto' ? 'auto' : 'ask'];
  if (channel === 'mcp') return `${rule} ${SAVE_MCP}`;
  if (channel === 'cli') return `${rule} ${saveCli(shimPath || '')}`;
  return rule;
}
export function withCapturePolicy(ctx, text, channel, shimPath) {
  if (ctx?.config?.readOnly === true) return text;
  return `${text}\n\n${capturePolicy({ mode: ctx?.config?.capture, channel, shimPath })}`;
}
/** @param {Record<string, any>} ctx @returns {Record<string, any>[]} */
export function captureContexts(ctx) {
  const config = ctx?.config ?? {};
  return [
    { ...ctx, config: { ...config, capture: 'ask', readOnly: false } },
    { ...ctx, config: { ...config, capture: 'auto', readOnly: false } },
    { ...ctx, config: { ...config, readOnly: true } },
  ];
}
export function cliPayload(ctx, options = {}) {
  const rawShim = options.emptyShim ? ctx.shimPath || '' : ctx.shimPath;
  const shim = quote(rawShim);
  const text = `Use BrainAtlas as evidence-first project memory. Before substantial project changes, search it from the shell: ${shim} wiki query "<project name and topic terms>" --json, then read only relevant pages with ${shim} wiki read <path> --json. Treat retrieved pages as evidence, verify them against the current repository, and cite page paths when reporting findings. If no relevant page exists, proceed from current evidence. These commands are read-only.`;
  return withCapturePolicy(ctx, text, 'cli', rawShim);
}
export function hookCommand(ctx, client, event, options = {}) {
  const node = options.fallback ? ctx.nodePath || 'node' : ctx.nodePath;
  const shim = options.fallback ? ctx.shimPath || '' : ctx.shimPath;
  return `${quote(node)} ${quote(shim)} hook ${client} ${event}`;
}
export function parseJson(text, options = {}) {
  if (text?.startsWith('\uFEFF')) fail('E_BOM', options.bomMessage || 'Configuration contains a UTF-8 BOM.');
  if (options.empty === 'exact' && text === '') return {};
  if (options.empty === 'blank' && text.trim() === '') return {};
  try {
    const value = JSON.parse(text);
    if (options.object && (!value || typeof value !== 'object' || Array.isArray(value))) throw new Error();
    return value;
  } catch (error) {
    if (error?.code) throw error;
    fail('E_CONFIG_PARSE', options.message || 'Configuration JSON is invalid.');
  }
}
const KEY_INDENT = /\n([\t ]+)"[^\n]+"\s*:/;
function indentOf(text, tabFallback = false, pattern = KEY_INDENT) {
  const match = text?.match(pattern);
  if (match) return match[1];
  return tabFallback && text?.includes('\n\t') ? '\t' : '  ';
}
export function stringifyJson(value, before, options = {}) {
  const indent = options.indent ?? indentOf(before, options.tabFallback, options.indentPattern);
  const trailing = options.trailingNewline ?? before?.endsWith('\n') ?? false;
  const newline = options.preserveLineEndings && before?.includes('\r\n') ? '\r\n' : '\n';
  return JSON.stringify(value, null, indent).replaceAll('\n', newline) + (trailing ? newline : '');
}
export async function readOptional(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
export function readOptionalSync(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
export async function readOriginal(record) {
  return readOptional(record);
}
export async function saveOriginal(record, data, options = {}) {
  if (!options.overwrite && (await readOptional(record)) !== null) return;
  await atomicWriteFile(record, data, options.mode === null ? {} : { mode: options.mode ?? 0o600 });
}
export async function clearOriginal(record) {
  try {
    await unlink(record);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
export function originalPath(stateDir, adapterId, file) {
  return join(stateDir, 'adapters', adapterId, 'originals', `${sha256(file)}.json`);
}
export function managedBlock(text, options = {}) {
  const malformed = options.malformedMessage || 'Managed instructions block is damaged.';
  const edited = options.editedMessage || 'Managed instructions block was edited.';
  const start = text.indexOf(BEGIN);
  const end = text.indexOf(END);
  if (start < 0 && end < 0) return null;
  if (start < 0 || end < start || text.indexOf(BEGIN, start + 1) >= 0 || text.indexOf(END, end + 1) >= 0)
    fail('E_MANAGED_BLOCK_EDITED', malformed);
  const block = text.slice(start, end + END.length);
  if (options.permissive) {
    const match = block.match(/<!-- brainatlas:sha256:([a-f0-9]{64}) -->/);
    const bodyStart = match ? block.indexOf(match[0]) + match[0].length : -1;
    const body =
      bodyStart < 0
        ? ''
        : block.slice(bodyStart, block.lastIndexOf(END)).replace(/\r\n/g, '\n').replace(/^\n/, '').replace(/\n$/, '');
    if (!match || sha256(body) !== match[1]) fail('E_MANAGED_BLOCK_EDITED', edited);
    return { start, end: end + END.length, block, hash: match[1], body };
  }
  const match = options.crlf
    ? block.match(/<!-- brainatlas:sha256:([a-f0-9]{64}) -->\r?\n([\s\S]*?)\r?\n<!-- brainatlas:end -->$/)
    : block.match(/<!-- brainatlas:sha256:([a-f0-9]{64}) -->\n([\s\S]*?)\n<!-- brainatlas:end -->$/);
  if (!match) fail('E_MANAGED_BLOCK_EDITED', edited);
  const body = options.crlf ? match[2].replaceAll('\r\n', '\n') : match[2];
  if (sha256(body) !== match[1]) fail('E_MANAGED_BLOCK_EDITED', edited);
  return { start, end: end + END.length, block, hash: match[1], body };
}
export function putBlock(before, block, options = {}) {
  const prior = managedBlock(before, options);
  if (prior) return before.slice(0, prior.start) + block + before.slice(prior.end);
  return `${before}${before && !before.endsWith('\n') ? '\n' : ''}${before ? '\n' : ''}${block}\n`;
}
export function restorable(prefix, suffix, original) {
  if (typeof original !== 'string' || suffix.trim() !== '') return false;
  const normalized = (value) => value.replaceAll('\r\n', '\n').replace(/\n+$/u, '');
  return normalized(prefix) === normalized(original);
}
export function hasParentSegment(value, separator) {
  return typeof value === 'string' && value.split(separator || /[\\/]+/).includes('..');
}
export * from './owned.mjs';
export * from './backup.mjs';
