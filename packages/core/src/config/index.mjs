// SPDX-License-Identifier: MIT
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { BACKUP_DIR, backupTarget } from '../adapter-kit/backup.mjs';
import { BrainAtlasError } from '../util/errors.mjs';
import { ensurePrivateDir } from '../util/index.mjs';
import { readStandard, STANDARD_VERSION, VAULT_STANDARD_KEYS } from './standard.mjs';

export * from './standard.mjs';

/** @typedef {{schemaVersion:1,profile:'lite'|'full'|'custom',channel?:'mcp'|'cli',channels?:{'claude-code'?:'mcp'|'cli',codex?:'mcp'|'cli','copilot-vscode'?:'mcp'|'cli','gemini-cli'?:'mcp'|'cli',kiro?:'mcp'|'cli'},vault:{path:string},modules:string[],agents:string[],scope:'global'|'vault',retrieval:{budgetChars:number,abstainThreshold:number,exclude?:string[],shadow?:{abstainThreshold:number},pullLowConfidence?:boolean},hooks:{mode:'normal'|'economic'|'manual',deadlineMs:number,disclosure?:'full'|'progressive'},safety:{secretFilter:boolean,extraDenyGlobs:string[],allow?:Array<{path:string,ruleId:string,sha256?:string}>},okf:{level:'warn'|'strict'},sync:{transport:string|null,options:object},semantic:{enabled:boolean,baseUrl:string,model:string,dims:number,queryPrefix:string,documentPrefix:string,minScore:number,mode:'semantic-primary'|'rrf',timeoutMs:number,indexTimeoutMs:number,indexBatchSize:number,keepAlive?:string,allowRemote:boolean},writes?:{requireExpectedSha:boolean},maintain?:{synthesis?:{mode?:'off'|'shadow'|'on',command?:string[],pagesPerWeek?:number,maxInputChars?:number,maxCallsPerWeek?:number,maxUsdPerWeek?:number,usdPer1kTokens?:number,timeoutMs?:number}},capture?:'ask'|'auto',stateDir?:string,keepReleases?:number,telemetry:false,readOnly:boolean,node:{path:string}}} Config */

export const CHANNEL_AGENTS = Object.freeze(['claude-code', 'codex', 'copilot-vscode', 'gemini-cli', 'kiro']);

export function effectiveChannel(config, agent) {
  const map = config && typeof config === 'object' ? config.channels : undefined;
  if (map && typeof map === 'object' && !Array.isArray(map) && Object.hasOwn(map, agent)) {
    const value = map[agent];
    if (value === 'mcp' || value === 'cli') return value;
  }
  return config && typeof config === 'object' && config.channel === 'cli' ? 'cli' : 'mcp';
}

export function captureMode(config) {
  return config?.capture === 'auto' ? 'auto' : 'ask';
}

/** @type {object} */
export const CONFIG_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  additionalProperties: false,
  required: [
    'schemaVersion',
    'profile',
    'vault',
    'modules',
    'agents',
    'scope',
    'retrieval',
    'hooks',
    'safety',
    'okf',
    'sync',
    'telemetry',
    'readOnly',
    'node',
  ],
  properties: {
    schemaVersion: { type: 'integer', enum: [1] },
    profile: { type: 'string', enum: ['lite', 'full', 'custom'] },
    channel: { type: 'string', enum: ['mcp', 'cli'] },
    capture: { type: 'string', enum: ['ask', 'auto'] },
    channels: {
      type: 'object',
      properties: Object.fromEntries(CHANNEL_AGENTS.map((name) => [name, { type: 'string', enum: ['mcp', 'cli'] }])),
      additionalProperties: false,
    },
    vault: {
      type: 'object',
      required: ['path'],
      properties: { path: { type: 'string', minLength: 1 } },
      additionalProperties: false,
    },
    modules: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
    agents: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
    scope: { type: 'string', enum: ['global', 'vault'] },
    retrieval: {
      type: 'object',
      required: ['budgetChars', 'abstainThreshold'],
      properties: {
        budgetChars: { type: 'integer', minimum: 1 },
        abstainThreshold: { type: 'number', minimum: 0, maximum: 1 },
        exclude: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 200 }, uniqueItems: true },
        pullLowConfidence: { type: 'boolean' },
        shadow: {
          type: 'object',
          required: ['abstainThreshold'],
          properties: { abstainThreshold: { type: 'number', minimum: 0, maximum: 1 } },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    hooks: {
      type: 'object',
      required: ['mode', 'deadlineMs'],
      properties: {
        mode: { type: 'string', enum: ['normal', 'economic', 'manual'] },
        deadlineMs: { type: 'integer', minimum: 1 },
        disclosure: { type: 'string', enum: ['full', 'progressive'] },
      },
      additionalProperties: false,
    },
    safety: {
      type: 'object',
      required: ['secretFilter', 'extraDenyGlobs'],
      properties: {
        secretFilter: { type: 'boolean' },
        extraDenyGlobs: { type: 'array', items: { type: 'string' } },
        allow: {
          type: 'array',
          items: {
            type: 'object',
            required: ['path', 'ruleId'],
            properties: {
              path: { type: 'string', minLength: 1 },
              ruleId: { type: 'string', pattern: '^[a-z][a-z0-9-]{0,63}$' },
              sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    okf: {
      type: 'object',
      required: ['level'],
      properties: { level: { type: 'string', enum: ['warn', 'strict'] } },
      additionalProperties: false,
    },
    sync: {
      type: 'object',
      required: ['transport', 'options'],
      properties: { transport: { type: ['string', 'null'] }, options: { type: 'object' } },
      additionalProperties: false,
    },
    semantic: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' },
        baseUrl: { type: 'string', minLength: 1 },
        model: { type: 'string', minLength: 1 },
        dims: { type: 'integer', minimum: 1 },
        queryPrefix: { type: 'string' },
        documentPrefix: { type: 'string' },
        minScore: { type: 'number', minimum: -1, maximum: 1 },
        mode: { type: 'string', enum: ['semantic-primary', 'rrf'] },
        timeoutMs: { type: 'integer', minimum: 1 },
        indexTimeoutMs: { type: 'integer', minimum: 1 },
        indexBatchSize: { type: 'integer', minimum: 1, maximum: 64 },
        keepAlive: { type: 'string', pattern: '^(?:0|[1-9][0-9]{0,4}[smh])$' },
        allowRemote: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    writes: {
      type: 'object',
      properties: { requireExpectedSha: { type: 'boolean' } },
      additionalProperties: false,
    },
    maintain: {
      type: 'object',
      properties: {
        synthesis: {
          type: 'object',
          properties: {
            mode: { type: 'string', enum: ['off', 'shadow', 'on'] },
            command: { type: 'array', items: { type: 'string' } },
            pagesPerWeek: { type: 'integer', minimum: 1, maximum: 3 },
            maxInputChars: { type: 'integer', minimum: 1000, maximum: 200000 },
            maxCallsPerWeek: { type: 'integer', minimum: 1, maximum: 10 },
            maxUsdPerWeek: { type: 'number', minimum: 0, maximum: 20 },
            usdPer1kTokens: { type: 'number', minimum: 0, maximum: 1 },
            timeoutMs: { type: 'integer', minimum: 10000, maximum: 600000 },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    keepReleases: { type: 'integer', minimum: 0 },
    capture: { type: 'string', enum: ['ask', 'auto'] },
    telemetry: { const: false },
    readOnly: { type: 'boolean' },
    node: { type: 'object', required: ['path'], properties: { path: { type: 'string' } }, additionalProperties: false },
  },
};

export const PROFILES = Object.freeze({
  lite: Object.freeze({ modules: Object.freeze([]), lockedKeys: Object.freeze(['telemetry', 'safety.secretFilter']) }),
  full: Object.freeze({ modules: Object.freeze(['*']), lockedKeys: Object.freeze(['safety.secretFilter']) }),
  custom: Object.freeze({ modules: Object.freeze([]), lockedKeys: Object.freeze([]) }),
});

export const SEMANTIC_DEFAULTS = Object.freeze({
  enabled: false,
  baseUrl: 'http://127.0.0.1:11434',
  model: 'embeddinggemma:300m-qat-q4_0',
  dims: 768,
  queryPrefix: 'task: search result | query: ',
  documentPrefix: 'title: none | text: ',
  minScore: 0.45,
  mode: 'semantic-primary',
  timeoutMs: 5000,
  indexTimeoutMs: 120000,
  indexBatchSize: 32,
  keepAlive: '30m',
  allowRemote: false,
});

const { keepAlive: _keepAlive, ...WRITTEN_SEMANTIC_DEFAULTS } = SEMANTIC_DEFAULTS;

const clone = (value) => structuredClone(value);
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const pathName = (path) => path || '$';
const isObjectSchema = (schema) =>
  Boolean(schema) && (schema.type === 'object' || (Array.isArray(schema.type) && schema.type.includes('object')));
const RESERVED_KEY_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const hasReservedSegment = (keys) => keys.some((key) => RESERVED_KEY_SEGMENTS.has(key));

function resolveConfigKey(keys) {
  const entries = [];
  let node = CONFIG_SCHEMA;
  let freeForm = false;
  for (const key of keys) {
    if (!freeForm) {
      if (node && typeof node === 'object' && node.properties) {
        if (!has(node.properties, key)) return null;
        node = node.properties[key];
        entries.push({ schema: node });
        continue;
      }
      if (!isObjectSchema(node)) return null;
      freeForm = true;
    }
    entries.push({ schema: null });
  }
  return entries;
}
function error(path, code, message) {
  return { path: pathName(path), code, message };
}

function validateSchema(value, schema, path, errors) {
  if (has(schema, 'const') && value !== schema.const)
    errors.push(error(path, 'E_CONST', `Invalid value for ${pathName(path)}.`));
  if (schema.enum && !schema.enum.includes(value))
    errors.push(error(path, 'E_ENUM', `Invalid value for ${pathName(path)}.`));
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const matches = types.some((type) =>
      type === 'null'
        ? value === null
        : type === 'array'
          ? Array.isArray(value)
          : type === 'integer'
            ? Number.isInteger(value)
            : type === 'number'
              ? typeof value === 'number' && Number.isFinite(value)
              : type === 'object'
                ? value !== null && typeof value === 'object' && !Array.isArray(value)
                : typeof value === type
    );
    if (!matches) {
      errors.push(error(path, 'E_TYPE', `Invalid type for ${pathName(path)}.`));
      return;
    }
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum)
      errors.push(error(path, 'E_MINIMUM', `${pathName(path)} is below its minimum.`));
    if (schema.maximum !== undefined && value > schema.maximum)
      errors.push(error(path, 'E_MAXIMUM', `${pathName(path)} is above its maximum.`));
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength)
      errors.push(error(path, 'E_MIN_LENGTH', `${pathName(path)} is too short.`));
    if (schema.pattern && !new RegExp(schema.pattern).test(value))
      errors.push(error(path, 'E_PATTERN', `${pathName(path)} has an invalid format.`));
  }
  if (Array.isArray(value)) {
    if (schema.items) value.forEach((item, index) => validateSchema(item, schema.items, `${path}[${index}]`, errors));
    if (schema.uniqueItems)
      for (let i = 0; i < value.length; i++)
        for (let j = 0; j < i; j++)
          if (JSON.stringify(value[i]) === JSON.stringify(value[j])) {
            errors.push(error(path, 'E_UNIQUE', `${pathName(path)} contains duplicate items.`));
            return;
          }
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && schema.properties) {
    for (const key of schema.required || [])
      if (!has(value, key))
        errors.push(
          error(path ? `${path}.${key}` : key, 'E_REQUIRED', `Missing required key ${path ? `${path}.` : ''}${key}.`)
        );
    for (const key of Object.keys(value)) {
      if (!has(schema.properties, key)) {
        if (schema.additionalProperties === false)
          errors.push(
            error(
              path ? `${path}.${key}` : key,
              'E_ADDITIONAL_PROPERTY',
              `Unknown key ${path ? `${path}.` : ''}${key}.`
            )
          );
      } else validateSchema(value[key], schema.properties[key], path ? `${path}.${key}` : key, errors);
    }
  }
}

export function defaultConfig(profile) {
  if (!has(PROFILES, profile)) throw new BrainAtlasError('E_PROFILE', 'Unknown configuration profile.');
  return {
    schemaVersion: 1,
    profile,
    vault: { path: '.' },
    modules: [...PROFILES[profile].modules],
    agents: [],
    scope: 'global',
    retrieval: { budgetChars: 4000, abstainThreshold: 0.35 },
    hooks: { mode: 'normal', deadlineMs: 1000 },
    safety: { secretFilter: true, extraDenyGlobs: [], allow: [] },
    okf: { level: 'warn' },
    sync: { transport: null, options: {} },
    semantic: { ...WRITTEN_SEMANTIC_DEFAULTS },
    telemetry: false,
    readOnly: false,
    node: { path: 'node' },
  };
}

export const SECRET_FILTER_OFF_WARNING =
  'safety.secretFilter is off: writes are no longer refused for secret-like content. Hook redaction, path deny globs and sync scans stay on.';

export function secretFilterEnabled(cfg) {
  return cfg?.safety?.secretFilter !== false;
}

function withStandardApplied(config, applied) {
  return Object.defineProperty(config, 'standardApplied', {
    value: applied,
    enumerable: false,
    configurable: true,
  });
}

function pathValue(obj, key) {
  return key.split('.').reduce((value, part) => (value && typeof value === 'object' ? value[part] : undefined), obj);
}

function setPathValue(obj, key, value) {
  const parts = key.split('.');
  let target = obj;
  for (const part of parts.slice(0, -1)) target = target[part];
  target[parts.at(-1)] = clone(value);
}

function deletePathValue(obj, key) {
  const parts = key.split('.');
  let target = obj;
  for (const part of parts.slice(0, -1)) target = target[part];
  delete target[parts.at(-1)];
}

async function preserveDeviceStandardValues(config, file, deviceKeys) {
  const { standard } = await readStandard(config.vault?.path);
  if (!standard || standard.standardVersion !== STANDARD_VERSION) return config;
  let existing;
  try {
    existing = JSON.parse(await readFile(file, 'utf8'));
  } catch (cause) {
    if (cause?.code === 'ENOENT') return config;
    throw new BrainAtlasError('E_CONFIG_READ', 'Could not read configuration.');
  }
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return config;
  const out = clone(config);
  for (const key of VAULT_STANDARD_KEYS) {
    if (deviceKeys.includes(key)) continue;
    const prior = pathValue(existing, key);
    if (prior === undefined) deletePathValue(out, key);
    else setPathValue(out, key, prior);
  }
  return out;
}

export function validateConfig(obj) {
  const errors = [];
  validateSchema(obj, CONFIG_SCHEMA, '', errors);
  if (
    obj &&
    typeof obj === 'object' &&
    !Array.isArray(obj) &&
    obj.safety &&
    typeof obj.safety === 'object' &&
    obj.safety.secretFilter === false &&
    obj.profile !== 'custom'
  )
    errors.push(
      error('safety.secretFilter', 'E_LOCKED_KEY', 'safety.secretFilter can only be disabled in the custom profile.')
    );
  if (obj?.keepReleases === 1) errors.push(error('keepReleases', 'E_MINIMUM', 'keepReleases must be 0 or at least 2.'));
  if (obj?.semantic?.baseUrl !== undefined) {
    try {
      const url = new URL(obj.semantic.baseUrl);
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        (!obj.semantic.allowRemote && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
      )
        throw new Error();
    } catch {
      errors.push(error('semantic.baseUrl', 'E_SEMANTIC_PROVIDER', 'Semantic provider configuration is invalid.'));
    }
  }
  const exclude = obj?.retrieval?.exclude;
  if (Array.isArray(exclude))
    exclude.forEach((pattern, index) => {
      if (
        typeof pattern === 'string' &&
        (pattern.startsWith('/') ||
          /^[A-Za-z]:/.test(pattern) ||
          pattern.includes('\\') ||
          pattern.split('/').includes('..'))
      ) {
        errors.push(
          error(
            `retrieval.exclude[${index}]`,
            'E_PATH_INVALID',
            'Retrieval exclude patterns must be relative to the search root.'
          )
        );
      }
    });
  const allow = obj?.safety?.allow;
  if (Array.isArray(allow)) {
    const seen = new Set();
    for (let index = 0; index < allow.length; index++) {
      const entry = allow[index];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const path = entry.path;
      if (
        typeof path === 'string' &&
        (path.startsWith('/') ||
          /^[A-Za-z]:[\\/]/.test(path) ||
          path.includes('\\') ||
          path.includes('\0') ||
          path.split('/').some((part) => !part || part === '.' || part === '..'))
      ) {
        errors.push(
          error(
            `safety.allow[${index}].path`,
            'E_PATH_INVALID',
            'Safety allow paths must be canonical vault-relative paths.'
          )
        );
      }
      if (typeof entry.ruleId === 'string') {
        if (entry.ruleId === 'denied-path' && has(entry, 'sha256'))
          errors.push(
            error(`safety.allow[${index}].sha256`, 'E_FINGERPRINT', 'Path findings do not have a content fingerprint.')
          );
        if (entry.ruleId !== 'denied-path' && !has(entry, 'sha256'))
          errors.push(
            error(`safety.allow[${index}].sha256`, 'E_FINGERPRINT', 'Content findings require a SHA-256 fingerprint.')
          );
      }
      if (typeof path === 'string' && typeof entry.ruleId === 'string') {
        const key = `${path}\0${entry.ruleId}\0${entry.sha256 ?? ''}`;
        if (seen.has(key))
          errors.push(error('safety.allow', 'E_UNIQUE', 'safety.allow contains duplicate fingerprints.'));
        seen.add(key);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

export async function loadConfig(options) {
  const { paths, env = {}, readOnly = false } = options || {};
  if (!paths?.configFile) throw new BrainAtlasError('E_PATHS', 'Configuration file path is required.');
  let text;
  try {
    text = await readFile(paths.configFile, 'utf8');
  } catch (cause) {
    if (cause?.code === 'ENOENT')
      return withStandardApplied(
        defaultConfig(/** @type {'lite'|'full'|'custom'} */ (env.BRAINATLAS_PROFILE || 'lite')),
        false
      );
    throw new BrainAtlasError('E_CONFIG_READ', 'Could not read configuration.');
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new BrainAtlasError('E_CONFIG_PARSE', 'Configuration file is not valid JSON.');
  }
  if (!Number.isInteger(value?.schemaVersion) || value.schemaVersion < 1) {
    const migrated = await migrateConfig(text, { ...backupOptions(paths, env), dryRun: readOnly });
    value = migrated.config;
    if (migrated.applied.length && !readOnly) await saveConfig(value, { paths });
  }
  const result = validateConfig(value);
  if (!result.ok) throw new BrainAtlasError('E_CONFIG_INVALID', 'Configuration is invalid.', result.errors);
  const loaded = { ...value, semantic: { ...WRITTEN_SEMANTIC_DEFAULTS, ...value.semantic } };
  const { standard } = loaded.vault?.path ? await readStandard(loaded.vault.path) : { standard: null };
  if (!standard || standard.standardVersion !== STANDARD_VERSION) return withStandardApplied(loaded, false);
  const effective = clone(loaded);
  if (standard.okf && has(standard.okf, 'level')) effective.okf.level = standard.okf.level;
  if (standard.retrieval) {
    if (has(standard.retrieval, 'budgetChars')) effective.retrieval.budgetChars = standard.retrieval.budgetChars;
    if (has(standard.retrieval, 'abstainThreshold'))
      effective.retrieval.abstainThreshold = standard.retrieval.abstainThreshold;
    if (has(standard.retrieval, 'exclude')) effective.retrieval.exclude = [...standard.retrieval.exclude];
  }
  if (standard.safety && has(standard.safety, 'extraDenyGlobs'))
    effective.safety.extraDenyGlobs = [...standard.safety.extraDenyGlobs];
  return withStandardApplied(effective, true);
}

export async function saveConfig(cfg, options) {
  const { paths } = options || {};
  const file = paths?.configFile;
  if (typeof file !== 'string' || !isAbsolute(file) || file.split(/[\\/]/).includes('..') || normalize(file) !== file)
    throw new BrainAtlasError('E_PATH_ESCAPE', 'Configuration file path is invalid.');
  const prepared = await preserveDeviceStandardValues(cfg, file, options?.deviceKeys ?? []);
  const result = validateConfig(prepared);
  if (!result.ok) throw new BrainAtlasError('E_CONFIG_INVALID', 'Configuration is invalid.', result.errors);
  const dir = dirname(file);
  const tmp = join(dir, `.config-${process.pid}-${Date.now()}.tmp`);
  await mkdir(dir, { recursive: true });
  try {
    await writeFile(tmp, `${JSON.stringify(prepared, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
  } catch {
    try {
      const { unlink } = await import('node:fs/promises');
      await unlink(tmp);
      // eslint-disable-next-line no-empty
    } catch {}
    throw new BrainAtlasError('E_CONFIG_WRITE', 'Could not save configuration.');
  }
}

export function setConfigValue(cfg, dottedKey, value) {
  if (!cfg || !has(PROFILES, cfg.profile) || typeof dottedKey !== 'string' || !dottedKey)
    throw new BrainAtlasError('E_CONFIG_KEY', 'Invalid configuration key.');
  const lockedValue = dottedKey === 'safety.secretFilter' ? true : dottedKey === 'telemetry' ? false : undefined;
  if (PROFILES[cfg.profile].lockedKeys.includes(dottedKey) && value !== lockedValue)
    throw new BrainAtlasError('E_LOCKED_KEY', `Configuration key ${dottedKey} is locked for this profile.`);
  const keys = dottedKey.split('.');
  if (keys.some((key) => !key) || hasReservedSegment(keys))
    throw new BrainAtlasError('E_CONFIG_KEY', 'Invalid configuration key.');
  const entries = resolveConfigKey(keys);
  if (!entries) throw new BrainAtlasError('E_CONFIG_KEY', `Unknown configuration key ${dottedKey}.`);
  const out = clone(cfg);
  if (keys[0] === 'semantic') out.semantic = { ...WRITTEN_SEMANTIC_DEFAULTS, ...out.semantic };
  let target = out;
  for (let index = 0; index < keys.length - 1; index += 1) {
    const key = keys[index];
    if (!has(target, key) || target[key] === undefined) {
      if (!isObjectSchema(entries[index].schema))
        throw new BrainAtlasError('E_CONFIG_KEY', `Unknown configuration key ${dottedKey}.`);
      target[key] = {};
    }
    if (!target[key] || typeof target[key] !== 'object' || Array.isArray(target[key]))
      throw new BrainAtlasError('E_CONFIG_KEY', `Unknown configuration key ${dottedKey}.`);
    target = target[key];
  }
  target[keys.at(-1)] = clone(value);
  const result = validateConfig(out);
  if (!result.ok) throw new BrainAtlasError('E_CONFIG_INVALID', 'Configuration is invalid.', result.errors);
  return out;
}

export function unsetConfigValue(cfg, dottedKey) {
  if (!cfg || !has(PROFILES, cfg.profile) || typeof dottedKey !== 'string' || !dottedKey)
    throw new BrainAtlasError('E_CONFIG_KEY', 'Invalid configuration key.');
  const keys = dottedKey.split('.');
  if (keys.some((key) => !key) || hasReservedSegment(keys))
    throw new BrainAtlasError('E_CONFIG_KEY', 'Invalid configuration key.');
  if (PROFILES[cfg.profile].lockedKeys.includes(dottedKey))
    throw new BrainAtlasError('E_LOCKED_KEY', `Configuration key ${dottedKey} is locked for this profile.`);
  const entries = resolveConfigKey(keys);
  if (!entries) throw new BrainAtlasError('E_CONFIG_KEY', `Unknown configuration key ${dottedKey}.`);
  const required = keys.length === 1 ? CONFIG_SCHEMA.required : entries.at(-2)?.schema?.required;
  if (Array.isArray(required) && required.includes(keys.at(-1)))
    throw new BrainAtlasError('E_CONFIG_KEY', `Configuration key ${dottedKey} is required.`);
  const out = clone(cfg);
  let target = out;
  for (const key of keys.slice(0, -1)) {
    if (!target[key] || typeof target[key] !== 'object' || Array.isArray(target[key])) return out;
    target = target[key];
  }
  if (has(target, keys.at(-1))) delete target[keys.at(-1)];
  const result = validateConfig(out);
  if (!result.ok) throw new BrainAtlasError('E_CONFIG_INVALID', 'Configuration is invalid.', result.errors);
  return out;
}

function backupOptions(paths, env) {
  if (typeof paths.dataDir !== 'string' || typeof env?.HOME !== 'string' || !env.HOME)
    return { backupDir: dirname(paths.configFile) };
  return {
    backupFile: backupTarget({ env, paths, now: new Date() }, 'core', paths.configFile, { style: 'dash' }),
    backupRoot: join(paths.dataDir, BACKUP_DIR),
  };
}

export async function migrateConfig(objOrText, options = {}) {
  const { backupDir, backupFile, backupRoot, now = new Date(), sourceText, dryRun = false, migrations } = options;
  let obj = objOrText;
  if (typeof objOrText === 'string') {
    try {
      obj = JSON.parse(objOrText);
    } catch {
      throw new BrainAtlasError('E_CONFIG_PARSE', 'Configuration file is not valid JSON.');
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj))
    throw new BrainAtlasError('E_CONFIG_INVALID', 'Configuration is invalid.');
  const migration = (await import('./migrations/000-to-1.mjs')).default;
  const chain = migrations || [migration];
  let current = clone(obj);
  const applied = [];
  let version = Number.isInteger(current?.schemaVersion) ? current.schemaVersion : 0;
  while (version < 1) {
    const migration = chain.find((item) => item.from === version);
    if (!migration || migration.to <= version)
      throw new BrainAtlasError('E_MIGRATION_MISSING', `No configuration migration from version ${version}.`);
    current = await migration.migrate(clone(current));
    version = migration.to;
    current.schemaVersion = version;
    applied.push(`${String(migration.from).padStart(3, '0')}-to-${migration.to}`);
  }
  const validation = validateConfig(current);
  if (!validation.ok)
    throw new BrainAtlasError('E_CONFIG_INVALID', 'Migrated configuration is invalid.', validation.errors);
  if (!applied.length) return { config: current, applied, backupPath: null };
  if (dryRun) return { config: current, applied, backupPath: null };
  if (!backupDir && !backupFile)
    throw new BrainAtlasError('E_BACKUP_DIR', 'A backup directory is required for migration.');
  if (backupFile) await ensurePrivateDir(dirname(backupFile), { root: backupRoot });
  else await mkdir(backupDir, { recursive: true });
  const backupPath = backupFile ?? join(backupDir, `config.json.bak.${now.toISOString()}`);
  const backupText = sourceText ?? (typeof objOrText === 'string' ? objOrText : `${JSON.stringify(obj)}\n`);
  await writeFile(backupPath, backupText, { flag: 'wx', mode: 0o600 });
  return { config: current, applied, backupPath };
}
