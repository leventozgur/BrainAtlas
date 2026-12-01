// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig } from '../../packages/core/src/config/index.mjs';
import { callToolInProcess } from '../../packages/mcp/src/index.mjs';
import { runWikiCommand } from '../../packages/cli/src/wiki.mjs';

const PAGE =
  '---\ntype: concept\ntitle: Sections\n---\n# Alpha\nalpha body\n\n## Beta\nbeta body\n\n## Beta\nsecond beta\n\n```md\n## Fake\nfake\n```\n';
const sha = (text) => createHash('sha256').update(text).digest('hex');

async function fixture(t, page = PAGE) {
  const base = await mkdtemp(join(tmpdir(), 'ba129-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const vault = join(base, 'vault');
  const wiki = join(vault, 'wiki');
  await mkdir(join(home, 'state'), { recursive: true });
  await mkdir(join(wiki, 'concepts'), { recursive: true });
  await writeFile(join(wiki, 'index.md'), '# Wiki Index\n');
  await writeFile(join(wiki, 'log.md'), '# Wiki log\n');
  await writeFile(join(wiki, 'concepts/sections.md'), page);
  const config = defaultConfig('lite');
  config.vault.path = vault;
  config.writes = { requireExpectedSha: false };
  const configFile = join(home, 'brainatlas.json');
  await writeFile(configFile, JSON.stringify(config));
  const options = {
    config,
    paths: { vaultDir: vault, stateDir: join(home, 'state') },
    env: { HOME: home, BRAINATLAS_PLATFORM: 'linux' },
  };
  const env = {
    HOME: home,
    BRAINATLAS_PLATFORM: 'linux',
    BRAINATLAS_OFFLINE: '1',
    BRAINATLAS_CONFIG: configFile,
    BRAINATLAS_VAULT: vault,
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_STATE_HOME: join(home, 'state'),
  };
  const call = async (name, args = {}, settings = {}) => {
    const result = await callToolInProcess({ ...options, ...settings }, name, args);
    return result.isError ? { error: result.text } : JSON.parse(result.text);
  };
  const ok = async (name, args = {}, settings = {}) => {
    const value = await call(name, args, settings);
    assert.equal(value.error, undefined, `${name}: ${value.error}`);
    return value;
  };
  const file = join(wiki, 'concepts/sections.md');
  const log = join(wiki, 'log.md');
  return { file, log, env, call, ok };
}

test('BA-129: a section patch replaces only that section and keeps the blank lines after it', async (t) => {
  const f = await fixture(t);
  const written = await f.ok('wiki_update_page', {
    path: 'concepts/sections.md',
    patch: { section: 'beta', content: '## Beta\nnew beta' },
  });
  assert.equal(written.updated, true);
  assert.equal(await readFile(f.file, 'utf8'), PAGE.replace('## Beta\nbeta body', '## Beta\nnew beta'));
  assert.match(await readFile(f.log, 'utf8'), /update-page/);
  const read = await f.ok('wiki_read_page', { path: 'concepts/sections.md', anchor: 'beta' });
  assert.equal(read.content, '## Beta\nnew beta');
});

test('BA-129: a heading inside a fence before the first section is not replaced', async (t) => {
  const page = '```md\n## Beta\nbeta body\n```\n## Beta\nbeta body\n\n# Tail\ntail body\n';
  const f = await fixture(t, page);
  await f.ok('wiki_update_page', {
    path: 'concepts/sections.md',
    patch: { section: 'beta', content: '## Beta\nnew beta' },
  });
  assert.equal(
    await readFile(f.file, 'utf8'),
    page.replace('## Beta\nbeta body\n\n# Tail', '## Beta\nnew beta\n\n# Tail')
  );
});

test('BA-129: trailing blank lines and content after the section are kept', async (t) => {
  const page = '---\ntype: concept\n---\n# A\na\n\n\n  \n# B\nb\n\n\n';
  const f = await fixture(t, page);
  await f.ok('wiki_update_page', {
    path: 'concepts/sections.md',
    patch: { section: 'a', content: '# A\nnew' },
  });
  assert.equal(await readFile(f.file, 'utf8'), page.replace('# A\na', '# A\nnew'));
});

test('BA-129: a repeated heading is edited through its unique anchor', async (t) => {
  const f = await fixture(t);
  await f.ok('wiki_update_page', {
    path: 'concepts/sections.md',
    patch: { section: 'beta-1', content: '## Beta\nchanged second' },
  });
  const text = await readFile(f.file, 'utf8');
  assert.ok(text.includes('## Beta\nbeta body'));
  assert.ok(text.includes('## Beta\nchanged second'));
});

test('BA-129: the section patch equals sending the whole page with that section text replaced', async (t) => {
  const a = await fixture(t);
  const b = await fixture(t);
  const section = await a.ok('wiki_read_page', { path: 'concepts/sections.md', anchor: 'beta' });
  const replacement = '## Beta\nreplaced beta\n\ntrailing  ';
  await a.ok('wiki_update_page', {
    path: 'concepts/sections.md',
    patch: { section: 'beta', content: replacement },
  });
  await b.ok('wiki_update_page', {
    path: 'concepts/sections.md',
    content: PAGE.replace(section.content, '## Beta\nreplaced beta\n\ntrailing'),
  });
  assert.equal(await readFile(a.file, 'utf8'), await readFile(b.file, 'utf8'));
  assert.equal(await readFile(a.file, 'utf8'), PAGE.replace(section.content, '## Beta\nreplaced beta\n\ntrailing'));
});

test('BA-129: a blank line after the frontmatter survives a section patch like a full rewrite', async (t) => {
  const page = '---\ntype: concept\ntitle: Blank\n---\n\n# Alpha\nalpha\n\n## Beta\nbeta\n';
  const a = await fixture(t, page);
  const b = await fixture(t, page);
  const replacement = '## Beta\nnew beta';
  await a.ok('wiki_update_page', { path: 'concepts/sections.md', patch: { section: 'beta', content: replacement } });
  await b.ok('wiki_update_page', { path: 'concepts/sections.md', content: page.replace('## Beta\nbeta', replacement) });
  const patched = await readFile(a.file, 'utf8');
  assert.equal(patched, await readFile(b.file, 'utf8'));
  assert.equal(patched, page.replace('## Beta\nbeta', replacement));
});

test('BA-129: an all-CRLF page stays all-CRLF after a section patch', async (t) => {
  const crlf = '---\r\ntype: concept\r\ntitle: CRLF\r\n---\r\n# A\r\na\r\n\r\n# B\r\nb\r\n';
  const f = await fixture(t, crlf);
  const replacement = '# A\nA new\nA extra\n\n';
  await f.ok('wiki_update_page', { path: 'concepts/sections.md', patch: { section: 'a', content: replacement } });
  const patched = await readFile(f.file, 'utf8');
  assert.equal(patched, '---\r\ntype: concept\r\ntitle: CRLF\r\n---\r\n# A\r\nA new\r\nA extra\r\n\r\n# B\r\nb\r\n');
  assert.equal(/(^|[^\r])\n/u.test(patched), false, JSON.stringify(patched));
  assert.equal(/\r(?!\n)/u.test(patched), false, JSON.stringify(patched));
});

test('BA-129: a CRLF section patch equals a full-page update with the same text', async (t) => {
  const crlf = '---\r\ntype: concept\r\ntitle: CRLF\r\n---\r\n# A\r\na\r\n\r\n# B\r\nb\r\n';
  const a = await fixture(t, crlf);
  const b = await fixture(t, crlf);
  const replacement = '# A\r\nA new\r\nA extra';
  await a.ok('wiki_update_page', { path: 'concepts/sections.md', patch: { section: 'a', content: replacement } });
  await b.ok('wiki_update_page', {
    path: 'concepts/sections.md',
    content: crlf.replace('# A\r\na', replacement),
  });
  const patched = await readFile(a.file, 'utf8');
  assert.equal(patched, await readFile(b.file, 'utf8'));
  assert.ok(patched.includes('# A\r\nA new\r\nA extra\r\n\r\n# B\r\nb'), JSON.stringify(patched));
});

test('BA-129: an unknown anchor is refused with E_INVALID_INPUT and nothing is written', async (t) => {
  const f = await fixture(t);
  const logBefore = await readFile(f.log, 'utf8');
  for (const anchor of ['missing', 'fake', 'beta-2', '']) {
    const refused = await f.call('wiki_update_page', {
      path: 'concepts/sections.md',
      patch: { section: anchor, content: 'nope' },
    });
    assert.match(refused.error ?? '', /^E_INVALID_INPUT: /, anchor);
    assert.equal(refused.error, 'E_INVALID_INPUT: Unknown anchor.');
  }
  assert.equal(await readFile(f.file, 'utf8'), PAGE);
  assert.equal(await readFile(f.log, 'utf8'), logBefore);
});

test('BA-129: section and content must come together and cannot mix with body or append', async (t) => {
  const f = await fixture(t);
  for (const patch of [
    { section: 'beta' },
    { content: 'only content' },
    { section: 'beta', content: 'x', body: 'y' },
    { section: 'beta', content: 'x', append: 'y' },
    { section: 5, content: 'x' },
    { section: 'beta', content: 5 },
    { section: 'beta', content: 'x', unknown: true },
  ]) {
    const refused = await f.call('wiki_update_page', { path: 'concepts/sections.md', patch });
    assert.match(refused.error ?? '', /^E_INVALID_INPUT: /, JSON.stringify(patch));
    assert.equal((refused.error ?? '').includes('only content'), false);
  }
  assert.equal(await readFile(f.file, 'utf8'), PAGE);
});

test('BA-129: frontmatter may be combined with a section patch', async (t) => {
  const f = await fixture(t);
  await f.ok('wiki_update_page', {
    path: 'concepts/sections.md',
    patch: { section: 'alpha', content: '# Alpha\nnew alpha', frontmatter: { status: 'confirmed' } },
  });
  const text = await readFile(f.file, 'utf8');
  assert.match(text, /status: confirmed/);
  assert.match(text, /type: concept/);
  assert.ok(text.includes('# Alpha\nnew alpha'));
  assert.ok(text.includes('## Beta\nbeta body'));
});

test('BA-129: expectedSha256 is the whole-file hash and a mismatch is E_CONFLICT', async (t) => {
  const f = await fixture(t);
  const read = await f.ok('wiki_read_page', { path: 'concepts/sections.md' });
  assert.equal(read.sha256, sha(PAGE));
  const conflict = await f.call('wiki_update_page', {
    path: 'concepts/sections.md',
    patch: { section: 'beta', content: 'no' },
    expectedSha256: sha('another page'),
  });
  assert.match(conflict.error ?? '', /^E_CONFLICT: /);
  assert.equal(await readFile(f.file, 'utf8'), PAGE);
  const written = await f.ok('wiki_update_page', {
    path: 'concepts/sections.md',
    patch: { section: 'beta', content: '## Beta\nwith sha' },
    expectedSha256: read.sha256,
  });
  assert.equal(written.sha256, sha(await readFile(f.file, 'utf8')));
});

test('BA-129: a page larger than the read limit is still editable by section', async (t) => {
  const big = `---\ntype: concept\ntitle: Big\n---\n# Big\n${'x'.repeat(25_000)}\n\n# Target\ntarget body\n`;
  const f = await fixture(t, big);
  const whole = await f.ok('wiki_read_page', { path: 'concepts/sections.md' });
  assert.equal(whole.truncated, true);
  assert.equal(whole.content.length, 20_000);
  await f.ok('wiki_update_page', {
    path: 'concepts/sections.md',
    patch: { section: 'target', content: '# Target\nnew target' },
  });
  assert.equal(await readFile(f.file, 'utf8'), big.replace('# Target\ntarget body', '# Target\nnew target'));
});

test('BA-129: changing the heading changes the anchor', async (t) => {
  const f = await fixture(t);
  await f.ok('wiki_update_page', {
    path: 'concepts/sections.md',
    patch: { section: 'alpha', content: '# Gamma\ngamma body' },
  });
  const gamma = await f.ok('wiki_read_page', { path: 'concepts/sections.md', anchor: 'gamma' });
  assert.equal(gamma.heading, 'Gamma');
  const alpha = await f.call('wiki_read_page', { path: 'concepts/sections.md', anchor: 'alpha' });
  assert.match(alpha.error ?? '', /^E_INVALID_INPUT: /);
});

test('BA-129: a secret-like section is refused and dry-run writes nothing', async (t) => {
  const f = await fixture(t);
  const logBefore = await readFile(f.log, 'utf8');
  const secret = await f.call('wiki_update_page', {
    path: 'concepts/sections.md',
    patch: { section: 'beta', content: 'password: hunter2secret' },
  });
  assert.match(secret.error ?? '', /^E_SECRET_DETECTED: /);
  assert.equal((secret.error ?? '').includes('hunter2secret'), false);
  assert.equal(await readFile(f.file, 'utf8'), PAGE);
  assert.equal(await readFile(f.log, 'utf8'), logBefore);

  const dry = await f.ok(
    'wiki_update_page',
    { path: 'concepts/sections.md', patch: { section: 'beta', content: '## Beta\ndry beta' } },
    { dryRun: true }
  );
  assert.equal(dry.dryRun, true);
  assert.equal(await readFile(f.file, 'utf8'), PAGE);
  assert.equal(await readFile(f.log, 'utf8'), logBefore);
});

test('BA-129: the CLI sends {section, content} from standard input', async (t) => {
  const f = await fixture(t);
  const result = await runWikiCommand(
    ['update', 'concepts/sections.md', '--section', 'beta', '--frontmatter-json', '{"status":"confirmed"}', '--json'],
    { env: f.env, stdin: '## Beta\ncli beta\n' }
  );
  assert.equal(result.sub, 'update');
  assert.equal(result.value.updated, true);
  const text = await readFile(f.file, 'utf8');
  assert.match(text, /status: confirmed/);
  assert.ok(text.includes('## Beta\ncli beta\n\n## Beta\nsecond beta'));
  assert.equal(text.includes('## Beta\nbeta body'), false);
});

test('BA-129: a CRLF full-page update writes the whole page with CRLF', async (t) => {
  const f = await fixture(t);
  const content = '---\r\ntype: concept\r\ntitle: CRLF full\r\n---\r\n# A\r\na\r\nb\r\n';
  await f.ok('wiki_update_page', { path: 'concepts/sections.md', content });
  assert.equal(await readFile(f.file, 'utf8'), content);
});

test('BA-129: an LF full-page update stays LF', async (t) => {
  const f = await fixture(t);
  const content = '---\ntype: concept\ntitle: LF full\n---\n# A\na\nb\n';
  await f.ok('wiki_update_page', { path: 'concepts/sections.md', content });
  assert.equal(await readFile(f.file, 'utf8'), content);
});

test('BA-129: a mixed-line-ending page takes a section patch as LF and equals a full rewrite', async (t) => {
  const page = '---\ntype: concept\ntitle: Mixed\n---\n# A\r\na\nb\r\n\n# B\nb\n';
  const a = await fixture(t, page);
  const b = await fixture(t, page);
  await a.ok('wiki_update_page', {
    path: 'concepts/sections.md',
    patch: { section: 'a', content: '# A\nA new' },
  });
  await b.ok('wiki_update_page', {
    path: 'concepts/sections.md',
    content: page.replace('# A\r\na\nb', '# A\nA new'),
  });
  const patched = await readFile(a.file, 'utf8');
  assert.equal(patched, await readFile(b.file, 'utf8'));
  assert.equal(patched, '---\ntype: concept\ntitle: Mixed\n---\n# A\nA new\n\n# B\nb\n');
  assert.equal(patched.includes('\r'), false);
});

test('BA-129: an empty-frontmatter page is written once without duplicated delimiters', async (t) => {
  const page = '---\n---\n# A\n\n## S\n\nx\n';
  const a = await fixture(t, page);
  const b = await fixture(t, page);
  await a.ok('wiki_update_page', { path: 'concepts/sections.md', patch: { section: 's', content: '## S\ny' } });
  await b.ok('wiki_update_page', { path: 'concepts/sections.md', content: '# A\n\n## S\ny\n' });
  const patched = await readFile(a.file, 'utf8');
  assert.equal(patched, await readFile(b.file, 'utf8'));
  assert.equal(patched, '# A\n\n## S\ny\n');
  assert.equal(patched.startsWith('---\n---'), false);
  assert.equal((await readFile(a.log, 'utf8')).match(/update-page/gu)?.length, 1);
});

test('BA-129: reading an anchor ignores blank lines after the frontmatter', async (t) => {
  for (const [gap, heading] of [
    ['\n', 'Alpha'],
    ['\n\n', 'Beta'],
  ]) {
    const page = `---\ntype: concept\ntitle: Blank\n---\n${gap}# ${heading}\nbody\n`;
    const f = await fixture(t, page);
    const read = await f.ok('wiki_read_page', { path: 'concepts/sections.md', anchor: heading.toLowerCase() });
    assert.equal(read.heading, heading);
    assert.equal(read.content, `# ${heading}\nbody`);
    assert.equal(read.content.startsWith('\n'), false);
  }
});

test('BA-129: a ~~~ fence hides headings from the section patch', async (t) => {
  const page =
    '---\ntype: concept\ntitle: Tilde\n---\n~~~md\n## Fake\ntilde fake\n~~~\n# Alpha\nalpha\n\n# Beta\nbeta\n';
  const a = await fixture(t, page);
  const b = await fixture(t, page);
  const section = await a.ok('wiki_read_page', { path: 'concepts/sections.md', anchor: 'beta' });
  const replacement = '# Beta\ntilde beta';
  await a.ok('wiki_update_page', { path: 'concepts/sections.md', patch: { section: 'beta', content: replacement } });
  await b.ok('wiki_update_page', { path: 'concepts/sections.md', content: page.replace(section.content, replacement) });
  const patched = await readFile(a.file, 'utf8');
  assert.equal(patched, await readFile(b.file, 'utf8'));
  assert.ok(patched.includes('# Beta\ntilde beta'), JSON.stringify(patched));
  assert.ok(patched.includes('~~~md\n## Fake\ntilde fake\n~~~'), JSON.stringify(patched));
});

test('BA-129: a fence holding ## x inside a section is not a heading boundary', async (t) => {
  const page =
    '---\ntype: concept\ntitle: Mid\n---\n# Alpha\nalpha intro\n\n```md\n## x\nfenced body\n```\n\nalpha tail\n\n# Beta\nbeta\n';
  const a = await fixture(t, page);
  const b = await fixture(t, page);
  const section = await a.ok('wiki_read_page', { path: 'concepts/sections.md', anchor: 'alpha' });
  assert.ok(section.content.includes('## x'), JSON.stringify(section.content));
  assert.ok(section.content.includes('alpha tail'), JSON.stringify(section.content));
  const replacement = '# Alpha\nrewritten alpha\n\n```md\n## x\nfenced body\n```\n\nalpha tail';
  await a.ok('wiki_update_page', { path: 'concepts/sections.md', patch: { section: 'alpha', content: replacement } });
  await b.ok('wiki_update_page', { path: 'concepts/sections.md', content: page.replace(section.content, replacement) });
  const patched = await readFile(a.file, 'utf8');
  assert.equal(patched, await readFile(b.file, 'utf8'));
  assert.ok(patched.includes('# Alpha\nrewritten alpha'), JSON.stringify(patched));
  assert.ok(patched.includes('```md\n## x\nfenced body\n```'), JSON.stringify(patched));
});

test('BA-129: a page starting with a BOM takes a section patch like a full rewrite', async (t) => {
  const cases = [
    '\uFEFF---\ntype: concept\ntitle: BOM\n---\n# Alpha\nalpha\n\n# Beta\nbeta\n',
    '\uFEFF# Alpha\nalpha\n\n# Beta\nbeta\n',
  ];
  for (const page of cases) {
    const a = await fixture(t, page);
    const b = await fixture(t, page);
    const section = await a.ok('wiki_read_page', { path: 'concepts/sections.md', anchor: 'beta' });
    const replacement = '# Beta\nbom beta';
    await a.ok('wiki_update_page', { path: 'concepts/sections.md', patch: { section: 'beta', content: replacement } });
    await b.ok('wiki_update_page', {
      path: 'concepts/sections.md',
      content: page.replace(section.content, replacement),
    });
    const patched = await readFile(a.file, 'utf8');
    assert.equal(patched, await readFile(b.file, 'utf8'));
    assert.ok(patched.includes('# Beta\nbom beta'), JSON.stringify(patched));
    assert.ok(patched.includes('# Alpha\nalpha'), JSON.stringify(patched));
  }
});

test('BA-129: top-level content cannot be combined with a section patch', async (t) => {
  const f = await fixture(t);
  const logBefore = await readFile(f.log, 'utf8');
  const refused = await f.call('wiki_update_page', {
    path: 'concepts/sections.md',
    content: PAGE,
    patch: { section: 'beta', content: '## Beta\nrefused' },
  });
  assert.match(refused.error ?? '', /^E_INVALID_INPUT: /);
  assert.equal(await readFile(f.file, 'utf8'), PAGE);
  assert.equal(await readFile(f.log, 'utf8'), logBefore);
});
