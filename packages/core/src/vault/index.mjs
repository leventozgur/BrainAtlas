// SPDX-License-Identifier: MIT
import { mkdir, readFile, readdir, writeFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import YAML from 'yaml';
import { BrainAtlasError } from '../util/errors.mjs';
import { packageRootFromUrl } from '../paths/index.mjs';
import { atomicWriteFile, resolveSafePath } from '../util/index.mjs';
import { managedPolicyBlock } from './policy.mjs';

const root = packageRootFromUrl(import.meta.url);
const markdown = (s) => (typeof s === 'string' ? s : String(s ?? ''));
const validRel = (s) =>
  typeof s === 'string' &&
  s.length > 0 &&
  !isAbsolute(s) &&
  !s.includes('\\') &&
  !s.includes('\0') &&
  s.split('/').every((p) => p && p !== '.' && p !== '..');
const fmError = (code) => ({
  code,
  message: code === 'E_FRONTMATTER_YAML' ? 'Frontmatter YAML is invalid.' : 'Frontmatter delimiters are invalid.',
});

export async function initVault(dir, options = {}) {
  const requested = resolve(dir);
  await mkdir(requested, { recursive: true });
  const base = await realpath(requested);
  const dirs = [
    'wiki/entities',
    'wiki/concepts',
    'wiki/sources',
    'wiki/summaries',
    'wiki/queries',
    'raw',
    'inbox',
    'planning',
  ];
  for (const item of dirs) {
    const directory = await resolveSafePath(base, item);
    await mkdir(directory, { recursive: true });
  }
  const files = [
    ['wiki/index.md', await readFile(join(root, 'templates/vault/index.md'), 'utf8')],
    ['wiki/log.md', await readFile(join(root, 'templates/vault/log.md'), 'utf8')],
    ['planning/backlog.md', await readFile(join(root, 'templates/vault/backlog.md'), 'utf8')],
  ];
  const policy = await readFile(join(root, 'templates/policy/AGENTS.md'), 'utf8');
  files.push(['AGENTS.md', managedPolicyBlock(policy)]);
  for (const [rel, content] of files) {
    const file = await resolveSafePath(base, rel);
    await mkdir(dirname(file), { recursive: true });
    try {
      await writeFile(file, content, { flag: 'wx' });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  return { path: base, created: [...dirs, ...files.map(([p]) => p)] };
}

export function parseFrontmatter(text) {
  const source = markdown(text).replace(/^\uFEFF/, '');
  const lines = source.split(/\r?\n/);
  if (lines[0] !== '---') return { data: {}, body: source, errors: [] };
  const end = lines.findIndex((line, i) => i > 0 && line === '---');
  if (end < 0) return { data: {}, body: '', errors: [fmError('E_FRONTMATTER_DELIMITER')] };
  const yamlText = lines.slice(1, end).join('\n');
  const doc = YAML.parseDocument(yamlText, { schema: 'core', uniqueKeys: true, prettyErrors: false, strict: true });
  if (doc.errors.length || (doc.contents && !YAML.isMap(doc.contents)))
    return { data: {}, body: lines.slice(end + 1).join('\n'), errors: [fmError('E_FRONTMATTER_YAML')] };
  let data;
  try {
    data = doc.contents ? doc.toJS({ mapAsMap: false, maxAliasCount: 0 }) : {};
  } catch {
    return { data: {}, body: lines.slice(end + 1).join('\n'), errors: [fmError('E_FRONTMATTER_YAML')] };
  }
  const normalize = (value) => {
    if (value instanceof Date) return Number.isNaN(value.valueOf()) ? null : value.toISOString();
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === 'object') for (const key of Object.keys(value)) value[key] = normalize(value[key]);
    return value;
  };
  return { data: normalize(data) ?? {}, body: lines.slice(end + 1).join('\n'), errors: [] };
}

export async function readPage(vaultDir, rel) {
  if (!validRel(rel)) throw new BrainAtlasError('E_PATH_ESCAPE', 'Page path is invalid.');
  const base = await realpath(resolve(vaultDir));
  const file = await resolveSafePath(base, rel);
  const parsed = parseFrontmatter(await readFile(file, 'utf8'));
  return { path: rel, ...parsed };
}

export async function listPages(vaultDir) {
  const base = resolve(vaultDir);
  const result = [];
  async function visit(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) await visit(file);
      else if (entry.isFile() && entry.name.endsWith('.md')) result.push(relative(base, file).split(sep).join('/'));
    }
  }
  await visit(join(base, 'wiki'));
  return result.sort();
}

// eslint-disable-next-line no-control-regex -- log notes reject C0/C1 control characters on purpose so a record stays on one line
const LOG_NOTE_CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;

export function validLogNote(note) {
  if (typeof note !== 'string') return false;
  const text = note.trim();
  return text.length >= 1 && text.length <= 300 && !LOG_NOTE_CONTROL.test(text);
}

export async function appendLog(vaultDir, entry, options = {}) {
  const base = await realpath(resolve(vaultDir));
  const rel = 'wiki/log.md';
  const parent = await resolveSafePath(base, 'wiki');
  await mkdir(parent, { recursive: true });
  const file = await resolveSafePath(base, rel);
  const timestamp = (options.now ?? new Date()).toISOString();
  const safeEntry = {};
  if (typeof entry?.action === 'string' && /^[a-z][a-z0-9_-]{0,31}$/i.test(entry.action))
    safeEntry.action = entry.action;
  if (
    typeof entry?.path === 'string' &&
    entry.path.startsWith('wiki/') &&
    validRel(entry.path) &&
    entry.path.length <= 240
  )
    safeEntry.path = entry.path;
  if (validLogNote(entry?.note)) safeEntry.note = entry.note.trim();
  let content = '';
  try {
    content = await readFile(file, 'utf8');
  } catch (cause) {
    if (cause?.code !== 'ENOENT') throw cause;
  }
  await (options.atomicWriter ?? atomicWriteFile)(file, `${content}\n- ${timestamp} ${JSON.stringify(safeEntry)}\n`);
}

export async function upsertIndexEntry(vaultDir, entry) {
  if (
    !validRel(entry?.path) ||
    !entry.path.startsWith('wiki/') ||
    typeof entry.title !== 'string' ||
    !entry.title.trim()
  )
    throw new BrainAtlasError('E_INDEX_ENTRY', 'Index entry is invalid.');
  const base = await realpath(resolve(vaultDir));
  const rel = 'wiki/index.md';
  const file = await resolveSafePath(base, rel);
  await mkdir(dirname(file), { recursive: true });
  let content;
  try {
    content = await readFile(file, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    content = '# Wiki index\n';
  }
  const row = `- [${entry.title.replace(/[[\]]/g, '')}](${entry.path})`;
  const lines = content
    .split(/\r?\n/)
    .filter((line) => !/^\s*- \[[^\]]*\]\(wiki\/[^)]*\)\s*$/.test(line) || !line.includes(`(${entry.path})`));
  const heading = lines.findIndex((line) => /^##? Entries\s*$/i.test(line));
  if (heading < 0) lines.push('', '## Entries', row);
  else lines.splice(heading + 1, 0, row);
  await atomicWriteFile(file, lines.join('\n').replace(/\n*$/, '\n'));
}
