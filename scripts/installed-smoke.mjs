// SPDX-License-Identifier: MIT
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = 'usage: node scripts/installed-smoke.mjs --dir <release folder> [--version <v>] [--profile full|lite]';
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PAGE_TYPES = ['entity', 'concept', 'source', 'summary', 'query'];

function parseArgs(argv) {
  const options = { dir: '', version: '', profile: '' };
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!['--dir', '--version', '--profile'].includes(key) || value === undefined || value.startsWith('--'))
      return null;
    options[key.slice(2)] = value;
  }
  if (!options.dir || (options.profile && !['full', 'lite'].includes(options.profile))) return null;
  return options;
}

const exists = async (path) => {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
};

function failure(result) {
  const text = `${result.stderr ?? ''}${result.stdout ?? ''}`;
  const code = /\bE_[A-Z0-9_]+\b/.exec(text)?.[0];
  return `exit ${result.status ?? result.signal ?? 'error'}${code ? ` ${code}` : ''}`;
}

function pageText(type, title) {
  return `---\ntype: ${type}\ntitle: "${title}"\ngenerated: "2026-11-01"\nstatus: proposed\nsources: []\nverified: []\nstale_after: "P90D"\n---\n\n# ${title}\n\nSmoke page body.\n`;
}

async function prepareKit(dir, work) {
  const kit = join(work, 'kit');
  await cp(dir, kit, { recursive: true });
  const signers = join(work, 'allowed_signers');
  const sums = join(kit, 'SHA256SUMS');
  const verified = (await exists(`${sums}.sig`))
    ? spawnSync(
        'ssh-keygen',
        [
          '-Y',
          'verify',
          '-f',
          join(kit, 'release', 'allowed_signers'),
          '-I',
          'brainatlas-release',
          '-n',
          'brainatlas-release',
          '-s',
          `${sums}.sig`,
        ],
        { input: await readFile(sums), stdio: ['pipe', 'ignore', 'ignore'] }
      ).status === 0
    : false;
  if (verified) {
    await cp(join(kit, 'release', 'allowed_signers'), signers);
    return { kit, signers, signing: 'release key' };
  }
  const key = join(work, 'smoke-key');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key], { stdio: 'ignore' });
  await writeFile(signers, `brainatlas-release ${(await readFile(`${key}.pub`, 'utf8')).trim()}\n`);
  await rm(`${sums}.sig`, { force: true });
  execFileSync('ssh-keygen', ['-Y', 'sign', '-f', key, '-n', 'brainatlas-release', sums], { stdio: 'ignore' });
  return { kit, signers, signing: 'throwaway key' };
}

async function smokeProfile(dir, version, profile, results) {
  const archive = `brainatlas-${version}-${profile}.tgz`;
  const work = await mkdtemp(join(tmpdir(), `brainatlas-smoke-${profile}-`));
  const record = (name, ok, detail = '') => {
    results.push({ profile, name, ok });
    process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${profile} ${name}${ok || !detail ? '' : `: ${detail}`}\n`);
    return ok;
  };
  const step = async (name, run) => {
    try {
      const detail = await run();
      return record(name, !detail, detail || '');
    } catch (error) {
      return record(name, false, error?.code ?? 'error');
    }
  };
  try {
    const home = join(work, 'home');
    const vault = join(work, 'vault');
    await mkdir(home, { recursive: true });
    const env = {
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_DATA_HOME: join(home, '.local', 'share'),
      XDG_STATE_HOME: join(home, '.local', 'state'),
      BRAINATLAS_OFFLINE: '1',
      LC_ALL: 'C',
      PATH: process.env.PATH || '/usr/bin:/bin',
      ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    };
    const exec = (file, args, input = '') =>
      spawnSync(file, args, { cwd: work, env, encoding: 'utf8', input, shell: false, maxBuffer: 16 * 1024 * 1024 });
    const { kit, signers, signing } = await prepareKit(dir, work);
    const dataDir =
      process.platform === 'darwin'
        ? join(home, 'Library', 'Application Support', 'BrainAtlas')
        : join(env.XDG_DATA_HOME, 'brainatlas');
    const launcher = join(dataDir, 'bin', 'brainatlas');

    const installed = await step(`install (install.sh, ${signing} signature)`, async () => {
      const result = exec(
        'sh',
        [
          join(kit, 'install.sh'),
          '--from',
          join(kit, archive),
          '--allowed-signers',
          signers,
          '--vault',
          vault,
          '--yes',
        ],
        ''
      );
      if (result.status !== 0) return failure(result);
      if (!(await exists(launcher))) return 'launcher missing';
      if (!(await exists(join(vault, 'wiki', 'index.md')))) return 'vault not created';
      return '';
    });
    if (!installed) return;

    const brainatlas = (args, input = '') => exec(launcher, [...args, '--json'], input);
    const command = (name, args, check, input = '') =>
      step(name, async () => {
        const result = brainatlas(args, input);
        if (result.status !== 0) return failure(result);
        let json;
        try {
          json = JSON.parse(result.stdout);
        } catch {
          return 'output is not JSON';
        }
        return (await check?.(json)) || '';
      });

    for (const type of PAGE_TYPES)
      await command(`wiki create ${type}`, ['wiki', 'create', type, `Smoke ${type}`, '--vault', vault], async (json) =>
        typeof json.path === 'string' && (await exists(join(vault, json.path))) ? '' : 'page file missing'
      );
    await command(
      'wiki write',
      ['wiki', 'write', 'concepts/smoke-written.md', '--vault', vault],
      async () => ((await exists(join(vault, 'wiki', 'concepts', 'smoke-written.md'))) ? '' : 'page file missing'),
      pageText('concept', 'Smoke written')
    );
    await command('wiki reindex', ['wiki', 'reindex', '--vault', vault]);
    await command(
      'plan new',
      ['plan', 'new', 'smoke', '--title', 'Smoke', '--purpose', 'Check the install', '--vault', vault],
      async () => ((await exists(join(vault, 'planning', 'projects', 'smoke.md'))) ? '' : 'project file missing')
    );
    await command(
      'plan add',
      ['plan', 'add', 'smoke', 'Check', 'the', 'install', '--id', 'SMOKE-1', '--vault', vault],
      async () =>
        (await readFile(join(vault, 'planning', 'projects', 'smoke.md'), 'utf8')).includes('SMOKE-1')
          ? ''
          : 'task missing'
    );

    await step('standard migrate --apply (skeleton and planning page)', async () => {
      await rm(join(vault, 'planning'), { recursive: true, force: true });
      await writeFile(join(vault, 'wiki', 'concepts', 'work-backlog.md'), '# Work backlog\n\n- ship it\n');
      const result = brainatlas(['standard', 'migrate', '--apply']);
      if (result.status !== 0) return failure(result);
      if (!(await exists(join(vault, 'planning', 'backlog.md')))) return 'backlog missing';
      return (await exists(join(vault, 'planning', 'projects', 'work-backlog.md'))) ? '' : 'planning page missing';
    });
    await command('agent refresh', ['agent', 'refresh']);
    await command('doctor', ['doctor']);
    await step('private state (query, then doctor reports no loose permissions)', async () => {
      const query = brainatlas(['wiki', 'query', 'smoke', '--vault', vault]);
      if (query.status !== 0) return failure(query);
      const report = brainatlas(['doctor']);
      let json;
      try {
        json = JSON.parse(report.stdout);
      } catch {
        return 'output is not JSON';
      }
      return Array.isArray(json.permissions) && json.permissions.length === 0
        ? ''
        : `${json.permissions?.length ?? 'unknown'} loose entries`;
    });
    await step('mcp server registers itself and removes its entry on exit', async () => {
      const stateServers =
        process.platform === 'darwin'
          ? join(dataDir, 'state', 'servers')
          : join(env.XDG_STATE_HOME, 'brainatlas', 'servers');
      const child = spawn(launcher, ['mcp'], { cwd: work, env, stdio: ['pipe', 'ignore', 'ignore'], shell: false });
      const exited = new Promise((done) => child.once('exit', done));
      const listing = async () =>
        (await readdir(stateServers).catch(() => [])).filter((name) => name.endsWith('.json'));
      const waitFor = async (want) => {
        for (let i = 0; i < 100; i += 1) {
          if ((await listing()).length > 0 === want) return true;
          await new Promise((done) => setTimeout(done, 100));
        }
        return false;
      };
      try {
        if (!(await waitFor(true))) return 'entry did not appear';
        const [name] = await listing();
        const entry = JSON.parse(await readFile(join(stateServers, name), 'utf8'));
        if (entry.pid !== child.pid || typeof entry.release !== 'string' || entry.release !== entry.version)
          return 'entry is invalid';
        child.kill('SIGTERM');
        await exited;
        return (await waitFor(false)) ? '' : 'entry was not removed';
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
    });
  } finally {
    spawnSync('chmod', ['-R', 'u+rwX', work], { stdio: 'ignore' });
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options) {
    process.stderr.write(`${USAGE}\n`);
    process.exitCode = 2;
    return;
  }
  const dir = resolve(options.dir);
  let version = options.version;
  if (!version) version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;
  const profiles = [];
  for (const profile of options.profile ? [options.profile] : ['full', 'lite'])
    if (await exists(join(dir, `brainatlas-${version}-${profile}.tgz`))) profiles.push(profile);
  if (!profiles.length) {
    process.stderr.write(`no profile archive for ${version} in the release folder\n`);
    process.exitCode = 1;
    return;
  }
  const results = [];
  for (const profile of profiles) await smokeProfile(dir, version, profile, results);
  const failed = results.filter((entry) => !entry.ok).length;
  process.stdout.write(
    `${failed ? 'FAIL' : 'PASS'} installed smoke: ${results.length - failed}/${results.length} steps, profiles ${profiles.join(', ')}\n`
  );
  if (failed) process.exitCode = 1;
}

await main();
