// SPDX-License-Identifier: MIT
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { resolvePaths } from '../paths/index.mjs';
import { BrainAtlasError, ensurePrivateDir } from '../util/index.mjs';

export const BACKUP_DIR = 'install-backups';
export const BACKUP_KEEP = 3;
export const STAMP_SOURCE = String.raw`(?:\d{8}T\d{9}Z|\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z|\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)`;
export const LEGACY_BACKUP = new RegExp(String.raw`^(.+)\.bak\.(${STAMP_SOURCE})$`);
export const TREE_BACKUP = new RegExp(String.raw`^(.+)\.(${STAMP_SOURCE})$`);

const doneByRun = new WeakMap();

export function backupStamp(now, options = {}) {
  const date = now instanceof Date ? now : options.useNowValue === false ? new Date() : new Date(now || Date.now());
  const iso = date.toISOString();
  return options.style === 'dash'
    ? iso.replace(/[:.]/g, '-')
    : options.style === 'colon'
      ? iso.replaceAll(':', '-')
      : options.style === 'iso'
        ? iso
        : iso.replaceAll(':', '').replaceAll('-', '').replaceAll('.', '');
}

export function backupName(file, now, options = {}) {
  return `${file}.bak.${backupStamp(now, options)}`;
}

export function backupDataDir(ctx) {
  if (typeof ctx?.paths?.dataDir === 'string') return ctx.paths.dataDir;
  return resolvePaths({ env: ctx.env, platform: ctx.platform || ctx.env?.BRAINATLAS_PLATFORM || process.platform })
    .dataDir;
}

export function backupRelative(home, file) {
  const target = resolve(file);
  if (typeof home === 'string' && home) {
    const rel = relative(resolve(home), target);
    if (rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) return rel;
  }
  return join('_root', relative(resolve(sep), target));
}

export function backupTarget(ctx, adapterId, file, options = {}) {
  const rel = backupRelative(ctx.env?.HOME, file);
  return join(backupDataDir(ctx), BACKUP_DIR, adapterId, `${rel}.${backupStamp(ctx.now, options)}`);
}

export async function writeBackup(ctx, adapterId, file, data, options = {}) {
  if (typeof file !== 'string' || !isAbsolute(file)) throw new BrainAtlasError('E_ARGUMENT', 'Backup file is invalid.');
  let done = null;
  if (ctx && typeof ctx === 'object') {
    done = doneByRun.get(ctx);
    if (!done) doneByRun.set(ctx, (done = new Map()));
    if (done.has(file)) return done.get(file);
  }
  const target = backupTarget(ctx, adapterId, file, options);
  await ensurePrivateDir(dirname(target), { root: join(backupDataDir(ctx), BACKUP_DIR) });
  const written = await writeBackupFile(target, data);
  done?.set(file, written);
  return written;
}

export async function writeBackupFile(target, data) {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
  for (let n = 0; ; n++) {
    const candidate = n === 0 ? target : `${target}.${n}`;
    try {
      await writeFile(candidate, bytes, { flag: 'wx', mode: 0o600 });
      return candidate;
    } catch (cause) {
      if (cause?.code !== 'EEXIST') throw cause;
    }
    const existing = await readFile(candidate).catch(() => null);
    if (existing?.equals(bytes)) return candidate;
  }
}
