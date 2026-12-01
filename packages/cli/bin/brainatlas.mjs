#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {
  VERSION,
  CLI_NAME,
  redact,
  resolvePaths,
  loadConfig,
  vaultStateDir,
  absoluteVaultPath,
  isUnexpectedError,
  recordUnexpected,
  failureMessage,
} from '@brainatlas/core';
import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { main } from '../src/index.mjs';
if (process.argv[2] === '--version' || process.argv[2] === '-V') {
  console.log(VERSION);
  process.exit(0);
}
try {
  await main();
} catch (error) {
  let cause = error?.safeCause ?? null;
  let stateDir;
  try {
    const paths = resolvePaths({
      platform: process.env.BRAINATLAS_PLATFORM || process.platform,
      env: process.env,
    });
    stateDir = paths.stateDir;
    try {
      const config = await loadConfig({ paths, env: process.env, readOnly: true });
      const configured =
        typeof config.stateDir === 'string' && isAbsolute(config.stateDir)
          ? config.stateDir
          : vaultStateDir(paths, absoluteVaultPath(config.vault.path, process.env.HOME));
      if (statSync(configured).isDirectory()) stateDir = configured;
    } catch {
      stateDir = paths.stateDir;
    }
  } catch {
    stateDir = undefined;
  }
  const unexpected = cause === null && isUnexpectedError(error);
  if (unexpected) {
    cause = recordUnexpected(error, {
      surface: 'cli',
      operation: process.argv[2],
      stateDir,
      env: process.env,
    });
  }
  const code = typeof error?.code === 'string' && !unexpected ? error.code : 'E_ERROR';
  const message = cause
    ? failureMessage(cause)
    : typeof error?.message === 'string'
      ? error.message
      : `${CLI_NAME} failed.`;
  if (cause && process.argv.slice(2).includes('--json')) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: { code, message: 'operation failed.', cause } })}\n`);
    console.error(`${code}: ${message}`);
  } else if (process.argv.slice(2).includes('--json')) {
    const redactedMessage = redact(message);
    const containsPath =
      Boolean(error?.path || (Array.isArray(error?.conflicts) && error.conflicts.length)) ||
      /(?:^|[\s("'=])(?:\/(?:[^\s,;:'"()]*)|~\/[^\s,;:'"()]*|[A-Za-z]:[\\/][^\s,;:'"()]*(?:[\\/][^\s,;:'"()]*)*|\.\.?[\\/][^\s,;:'"()]*)/.test(
        redactedMessage
      ) ||
      /\b[\w.-]+[\\/][\w./\\-]+/.test(redactedMessage);
    const safeMessage = containsPath ? `${CLI_NAME} command failed.` : redactedMessage;
    const home = process.env.HOME || '';
    const shorten = (item) =>
      home && typeof item === 'string' && (item === home || item.startsWith(`${home}/`))
        ? `~${item.slice(home.length)}`
        : item;
    const details =
      Array.isArray(error?.conflicts) && error.conflicts.every((item) => typeof item === 'string')
        ? { conflicts: error.conflicts.map((item) => redact(shorten(item))) }
        : {};
    process.stdout.write(`${JSON.stringify({ ok: false, error: { code, message: safeMessage, ...details } })}\n`);
    console.error(`${code}: ${message}`);
  } else {
    console.error(`${code}: ${message}`);
  }
  process.exitCode = code === 'E_COMMAND_UNKNOWN' ? 2 : 1;
}
