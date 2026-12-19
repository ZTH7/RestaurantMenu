import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, mkdir, writeFile, symlink, rename, rm } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { sandbox, put, sample } from './fixtures.mjs';

test('updating prices, changing modes and deleting a menu never needs a new slug', async t => {
  const { root, out } = await sandbox(t);
  const readHtml = () => readFile(join(out, 'casa.html'), 'utf8');
  const firstSrc = html => html.match(/<img src="([^"]+)"/)[1];
  await put(root, 'fast', 'casa', await sample({ count: 1 }));
  await build(root, out);
  const initial = firstSrc(await readHtml());
  assert.deepEqual(await readdir(join(out, 'assets')), [initial.split('/').pop()]);
  await put(root, 'fast', 'casa', await sample({ count: 1, price: '9,50 €' }));
  await build(root, out);
  assert.notEqual(firstSrc(await readHtml()), initial);
  const target = join(root, 'interactive', 'casa');
  await rename(join(root, 'fast', 'casa'), target);
  await build(root, out);
  assert.match(await readHtml(), /data-pdf="\/assets\/casa\.[0-9a-f]{16}\.pdf"/);
  await rm(target, { recursive: true });
  await build(root, out);
  await assert.rejects(readHtml(), { code: 'ENOENT' });
});
import { menuHtml } from '../scripts/html.mjs';
import { build, checkOutput } from '../scripts/build.mjs';

const pages = Array.from({ length: 12 }, (_, i) => ({
  strips: [{ src: `/assets/casa-${i + 1}.webp`, offsetY: 0, height: 3240 }], width: 2160, height: 3240
}));

test('fast HTML is readable without a PDF engine and defers distant pages', () => {
  const html = menuHtml({ slug: 'casa', mode: 'fast', pages, pdfUrl: null }, '/assets/reader-abc/');
  assert.equal((html.match(/<img\b/g) ?? []).length, 12);
  assert.equal((html.match(/fetchpriority="high"/g) ?? []).length, 1);
  assert.equal((html.match(/loading="lazy"/g) ?? []).length, 11);
  assert.match(html, /<img [^>]*casa-1\.webp[^>]*loading="eager"[^>]*fetchpriority="high"/);
  assert.match(html, /width="2160" height="3240"/);
  assert.doesNotMatch(html, /<script|<iframe|<embed|srcset=|\.pdf\b|pdfjs|user-scalable/i);
});

test('horizontal cover loads the next page immediately in interactive mode too', () => {
  const menu = { slug: 'sol', mode: 'interactive', pdfUrl: '/assets/sol.pdf',
    pages: [{ ...pages[0], height: 960 }, ...pages.slice(1)] };
  const html = menuHtml(menu, '/assets/reader-abc/');
  assert.equal((html.match(/loading="eager"/g) ?? []).length, 2);
  assert.equal((html.match(/fetchpriority="high"/g) ?? []).length, 1);
  assert.match(html, /data-pdf="\/assets\/sol\.pdf"/);
  assert.match(html, /<script type="module" src="\/assets\/reader-abc\/viewer\.mjs"/);
  assert.match(html, /casa-12\.webp/);
});

test('empty rebuild removes old pages, keeps 404 and only caches hashed assets', async t => {
  const { root, out } = await sandbox(t);
  await build(root, out);
  await writeFile(join(out, 'removed.html'), 'old menu');
  await build(root, out);
  assert.deepEqual((await readdir(out)).sort(), ['404.html', '_headers']);
  assert.match(await readFile(join(out, '404.html'), 'utf8'), /Carta no disponible\./);
  const headers = await readFile(join(out, '_headers'), 'utf8');
  assert.equal(headers.trim(), '/assets/*\n  Cache-Control: public, max-age=31536000, immutable');
});

test('build CLI reports a single diagnostic without nested parser stacks', async t => {
  const { root } = await sandbox(t);
  await put(root, 'fast', 'casa', Buffer.from('invalid'));
  const run = spawnSync(process.execPath, [resolve('scripts/build.mjs')], { cwd: dirname(root), encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr.trim(), /^Build failed: casa\/menu\.pdf: [^\r\n]+$/);
});

test('failed rebuild keeps the last successful output intact', async t => {
  const { root, out } = await sandbox(t);
  await put(root, 'fast', 'casa', await sample({ count: 1, price: '8,50 €' }));
  await build(root, out);
  const before = await readFile(join(out, 'casa.html'), 'utf8');
  await put(root, 'fast', 'casa', Buffer.from('not a PDF'));
  await assert.rejects(build(root, out), /casa/);
  assert.equal(await readFile(join(out, 'casa.html'), 'utf8'), before);
  assert.match(await readFile(join(out, '404.html'), 'utf8'), /Carta no disponible/);
});

test('refuses to overwrite a dist directory that is not a previous build', async t => {
  const { root, out } = await sandbox(t);
  await mkdir(out);
  const file = join(out, 'important.txt');
  await writeFile(file, 'keep');
  await assert.rejects(build(root, out), /output/i);
  assert.equal(await readFile(file, 'utf8'), 'keep');
});

test('never clears menu input or follows linked output', async t => {
  const { root, out } = await sandbox(t);
  await assert.rejects(build(root, root), /output/i);
  await assert.rejects(build(root, join(root, 'dist')), /output/i);
  await symlink(root, out, 'junction');
  await assert.rejects(build(root, out), /output/i);
  assert.deepEqual((await readdir(root)).sort(), ['fast', 'interactive']);
});

test('two interactive menus share one complete same-origin reader', async t => {
  const { root, out } = await sandbox(t);
  const pdf = await sample({ count: 1 });
  for (const slug of ['sol', 'casa']) await put(root, 'interactive', slug, pdf);
  await build(root, out);
  const assets = join(out, 'assets');
  const dirs = (await readdir(assets)).filter(name => name.startsWith('reader-'));
  assert.equal(dirs.length, 1);
  for (const slug of ['sol', 'casa']) {
    const html = await readFile(join(out, `${slug}.html`), 'utf8');
    assert.ok(html.includes(`/assets/${dirs[0]}/viewer.mjs`));
  }
  const files = await readdir(join(assets, dirs[0]));
  for (const name of ['viewer.mjs', 'viewer.css', 'layers.mjs', 'pdf.min.mjs', 'pdf.worker.min.mjs',
    'standard_fonts', 'cmaps', 'iccs', 'wasm', 'LICENSE']) assert.ok(files.includes(name), name);
});

test('Pages limits accept the boundary but reject one extra byte or file', () => {
  const files = Array.from({ length: 20_000 }, (_, i) => ({ path: `${i}`, size: 1 }));
  files[0].size = 25 * 1024 ** 2;
  assert.doesNotThrow(() => checkOutput(files));
  assert.throws(() => checkOutput([...files, { path: 'extra', size: 1 }]), /20000/);
  assert.throws(() => checkOutput([{ path: 'large.pdf', size: 25 * 1024 ** 2 + 1 }]), /large\.pdf/);
});
