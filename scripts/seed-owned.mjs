// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

export const SEED_TAGS = ['rc.17', 'rc.18', 'rc.19', 'rc.20', 'rc.21'];
const SEED_FILE = 'packages/core/src/adapter-kit/owned-seed.mjs';

const SCENARIOS = [
  { adapter: 'claude-code', config: { channel: 'cli' }, kind: 'claude-code:skill', match: /SKILL\.md$/ },
  {
    adapter: 'claude-code',
    config: { channel: 'cli', readOnly: true },
    kind: 'claude-code:skill',
    match: /SKILL\.md$/,
  },
  {
    adapter: 'copilot-vscode',
    config: { channel: 'mcp', agents: { copilot: {} } },
    kind: 'copilot-vscode:hook',
    match: /hooks\/brainatlas\.json$/,
  },
  {
    adapter: 'copilot-vscode',
    config: { channel: 'mcp', agents: { copilot: {} } },
    kind: 'copilot-vscode:instructions',
    match: /brainatlas\.instructions\.md$/,
  },
  {
    adapter: 'copilot-vscode',
    config: { channel: 'cli', agents: { copilot: {} } },
    kind: 'copilot-vscode:instructions',
    match: /brainatlas\.instructions\.md$/,
  },
];

function exportTree(root, tag) {
  const dir = mkdtempSync(join(tmpdir(), `owned-seed-${tag}-`));
  const archive = join(dir, 'tree.tar');
  execFileSync('git', ['archive', '-o', archive, `v0.1.0-${tag}`, 'packages', 'modules', 'vendor', 'package.json'], {
    cwd: root,
  });
  execFileSync('tar', ['-xf', archive, '-C', dir]);
  rmSync(archive);
  mkdirSync(join(dir, 'node_modules', '@brainatlas'), { recursive: true });
  for (const name of readdirSync(join(root, 'node_modules')))
    if (name !== '@brainatlas' && !name.startsWith('.'))
      symlinkSync(join(root, 'node_modules', name), join(dir, 'node_modules', name));
  const links = {
    core: 'packages/core',
    'adapter-claude-code': 'packages/adapters/claude-code',
    'adapter-copilot-vscode': 'packages/adapters/copilot-vscode',
  };
  for (const [name, target] of Object.entries(links))
    symlinkSync(join(dir, target), join(dir, 'node_modules', '@brainatlas', name));
  return dir;
}

export async function generateSeed(root, tags = SEED_TAGS) {
  const seed = {};
  for (const tag of tags) {
    const tree = exportTree(root, tag);
    try {
      const home = join(tree, 'home');
      for (const scenario of SCENARIOS) {
        const module = await import(
          pathToFileURL(join(tree, 'packages', 'adapters', scenario.adapter, 'src', 'index.mjs')).href
        );
        const ctx = {
          env: { HOME: home, BRAINATLAS_PLATFORM: 'linux' },
          platform: 'linux',
          scope: 'global',
          config: scenario.config,
          paths: { stateDir: join(home, '.state'), vault: join(home, 'vault') },
          nodePath: '/usr/bin/node',
          shimPath: '/opt/brainatlas/bin/brainatlas',
          now: new Date('2026-11-08T12:00:00.000Z'),
        };
        for (const change of module.plan(ctx).changes) {
          if (!scenario.match.test(change.file) || typeof change.after !== 'string') continue;
          const { normalizeOwned, sha256Text } = await import('../packages/core/src/adapter-kit/owned.mjs');
          const hash = sha256Text(normalizeOwned(change.after));
          const entries = (seed[scenario.kind] ??= []);
          const entry =
            entries.find((item) => item.sha256 === hash) ?? entries[entries.push({ sha256: hash, releases: [] }) - 1];
          if (!entry.releases.includes(tag)) entry.releases.push(tag);
        }
      }
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
  }
  return seed;
}

export function renderSeed(seed) {
  const sorted = Object.fromEntries(
    Object.keys(seed)
      .sort()
      .map((kind) => [kind, [...seed[kind]].sort((a, b) => a.sha256.localeCompare(b.sha256))])
  );
  return `// SPDX-License-Identifier: MIT
export const OWNED_SEED = ${JSON.stringify(sorted, null, 2)};
`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const text = renderSeed(await generateSeed(root));
  writeFileSync(join(root, SEED_FILE), text);
  execFileSync('npx', ['prettier', '--write', SEED_FILE], { cwd: root, stdio: 'ignore' });
  console.log(`wrote ${SEED_FILE}`);
}
