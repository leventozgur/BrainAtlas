// SPDX-License-Identifier: MIT
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, readlinkSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRIVATE_FILE_MODE, atomicWriteFileSync, ensurePrivateDirSync } from '../util/index.mjs';

const RELEASE_IN_PATH = /[\\/]releases[\\/]([^\\/]+)[\\/](?:packages|node_modules)[\\/]/;
const ENTRY_NAME = /^(\d{1,10})\.json$/;
const START_TOLERANCE_MS = 5000;
const GUARD_TTL_MS = 2000;

/**
 * @param {string} stateDir
 * @returns {string}
 */
export function serversDir(stateDir) {
  return join(stateDir, 'servers');
}

/**
 * @param {string | URL} fileUrl
 * @returns {string | null}
 */
export function releaseOfUrl(fileUrl) {
  try {
    const found = RELEASE_IN_PATH.exec(fileURLToPath(fileUrl));
    return found ? found[1] : null;
  } catch {
    return null;
  }
}

/**
 * @param {string} currentDir
 * @returns {string | null}
 */
export function installedRelease(currentDir) {
  try {
    const target = readlinkSync(currentDir);
    return basename(dirname(target)) === 'releases' ? basename(target) : null;
  } catch {
    return null;
  }
}

/**
 * @param {{currentDir: string, release: string | null | undefined, ttlMs?: number, now?: () => number}} options
 * @returns {() => boolean}
 */
export function createStaleGuard({ currentDir, release, ttlMs = GUARD_TTL_MS, now = Date.now }) {
  if (typeof release !== 'string' || !release || typeof currentDir !== 'string') return () => false;
  let checkedAt = -Infinity;
  let stale = false;
  return () => {
    const time = now();
    if (time - checkedAt >= ttlMs || time < checkedAt) {
      checkedAt = time;
      const installed = installedRelease(currentDir);
      stale = installed !== null && installed !== release;
    }
    return stale;
  };
}

const ELAPSED = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/;

/**
 * @param {string} text
 * @returns {number | null}
 */
export function parseElapsedMs(text) {
  const value = String(text ?? '').trim();
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const found = ELAPSED.exec(value);
  if (!found) return null;
  const [, days = 0, hours = 0, minutes, seconds] = found;
  return (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000;
}

/**
 * @param {string} field
 * @param {number} pid
 * @returns {string}
 */
function psField(field, pid) {
  const result = spawnSync('ps', ['-o', `${field}=`, '-p', String(pid)], {
    encoding: 'utf8',
    timeout: 2000,
    env: { LC_ALL: 'C', PATH: process.env.PATH ?? '/usr/bin:/bin' },
  });
  return result.status === 0 ? String(result.stdout ?? '').trim() : '';
}

/**
 * @param {number} pid
 * @param {{probe?: (field: string, pid: number) => string, now?: () => number}} [options]
 * @returns {number | null}
 */
export function processStartMs(pid, { probe = psField, now = Date.now } = {}) {
  try {
    for (const field of ['etimes', 'etime']) {
      const elapsed = parseElapsedMs(probe(field, pid));
      if (elapsed !== null) return now() - elapsed;
    }
    const time = Date.parse(probe('lstart', pid));
    return Number.isFinite(time) ? time : null;
  } catch {
    return null;
  }
}

/**
 * @param {{pid: number, startedAt: string}} entry
 * @param {{kill?: (pid: number, signal: number) => void, startMs?: (pid: number) => number | null}} [options]
 * @returns {boolean}
 */
export function isLive(entry, { kill = (pid, signal) => process.kill(pid, signal), startMs = processStartMs } = {}) {
  try {
    kill(entry.pid, 0);
  } catch (error) {
    if (/** @type {any} */ (error)?.code !== 'EPERM') return false;
  }
  const started = startMs(entry.pid);
  return started === null || started <= Date.parse(entry.startedAt) + START_TOLERANCE_MS;
}

/**
 * @param {string} dir
 * @param {string} name
 * @returns {{pid: number, version: string, release: string | null, startedAt: string} | null}
 */
function readEntry(dir, name) {
  const named = ENTRY_NAME.exec(name);
  if (!named) return null;
  try {
    const data = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    if (
      !data ||
      data.pid !== Number(named[1]) ||
      typeof data.version !== 'string' ||
      !data.version ||
      typeof data.startedAt !== 'string' ||
      !Number.isFinite(Date.parse(data.startedAt))
    )
      return null;
    return {
      pid: data.pid,
      version: data.version,
      release: typeof data.release === 'string' && data.release ? data.release : null,
      startedAt: data.startedAt,
    };
  } catch {
    return null;
  }
}

/**
 * @param {string} stateDir
 * @returns {{live: Array<{pid: number, version: string, release: string | null, startedAt: string}>, dead: string[]}}
 */
export function scanServers(stateDir) {
  const dir = serversDir(stateDir);
  /** @type {string[]} */
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return { live: [], dead: [] };
  }
  const live = [];
  const dead = [];
  for (const name of names.sort()) {
    const entry = readEntry(dir, name);
    if (!entry) continue;
    if (isLive(entry)) live.push(entry);
    else dead.push(name);
  }
  return { live, dead };
}

/**
 * @param {string} stateDir
 * @returns {number}
 */
export function pruneServers(stateDir) {
  const { dead } = scanServers(stateDir);
  let removed = 0;
  for (const name of dead)
    try {
      unlinkSync(join(serversDir(stateDir), name));
      removed += 1;
      // eslint-disable-next-line no-empty
    } catch {}
  return removed;
}

/**
 * @param {string} stateDir
 * @param {string | null} installed
 * @returns {{code: string, count: number, versions: string[], pids: number[], action: string} | null}
 */
export function staleServerFinding(stateDir, installed) {
  if (!installed) return null;
  const stale = scanServers(stateDir).live.filter((entry) => entry.release !== null && entry.release !== installed);
  if (!stale.length) return null;
  return {
    code: 'stale-mcp-server',
    count: stale.length,
    versions: [...new Set(stale.map((entry) => entry.version))].sort(),
    pids: stale.map((entry) => entry.pid),
    action: 'restart the agent sessions that use BrainAtlas',
  };
}

/**
 * @param {{code: string, count: number, versions: string[], action: string}} finding
 * @param {string} installed
 * @returns {string}
 */
export function formatStaleServers(finding, installed) {
  return `${finding.code}: ${finding.count} BrainAtlas MCP server${finding.count === 1 ? '' : 's'} still run${finding.count === 1 ? 's' : ''} ${finding.versions.join(', ')} (installed ${installed}); ${finding.action}.`;
}

/**
 * @param {{stateDir: string, release: string | null, pid?: number, now?: Date}} options
 * @returns {{file: string, remove: () => void}}
 */
export function registerServer({ stateDir, release, pid = process.pid, now = new Date() }) {
  const dir = serversDir(stateDir);
  ensurePrivateDirSync(dir, { root: stateDir });
  pruneServers(stateDir);
  const file = join(dir, `${pid}.json`);
  const startedAt = new Date(now.getTime() - process.uptime() * 1000).toISOString();
  const record = { pid, version: release ?? 'dev', release, startedAt };
  atomicWriteFileSync(file, `${JSON.stringify(record)}\n`, { mode: PRIVATE_FILE_MODE });
  return {
    file,
    remove: () => {
      try {
        unlinkSync(file);
        // eslint-disable-next-line no-empty
      } catch {}
    },
  };
}
