import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { sandbox, sample, put, largeSample } from './fixtures.mjs';
import { discover } from '../scripts/menus.mjs';
import { compileMenu } from '../scripts/render.mjs';

for (const mode of ['fast', 'interactive']) {
  test(`${mode}: rotated and portrait pages each have one nonempty WebP`, async t => {
    const { root, out } = await sandbox(t);
    const assets = join(out, 'assets');
    await mkdir(assets, { recursive: true });
    const file = await put(root, mode, 'casa', await sample({ rotated: true }));
    const [menu] = await discover(root);
    const { pages, pdfUrl } = await compileMenu(menu, assets);
    assert.deepEqual(pages.map(p => [p.width, p.height]), [[2160, 1440], [2160, 3240]]);
    assert.equal((await readdir(assets)).length, mode === 'fast' ? 2 : 3);
    for (const page of pages) {
      assert.equal(page.strips.length, 1);
      const image = sharp(await readFile(join(out, page.strips[0].src)));
      const m = await image.metadata();
      assert.deepEqual([m.format, m.width, m.height], ['webp', page.width, page.height]);
      assert.ok((await image.stats()).channels[0].min < 40, 'must not be a blank white page');
    }
    if (mode === 'fast') assert.equal(pdfUrl, null);
    else assert.deepEqual(await readFile(join(out, pdfUrl)), await readFile(file));
  });
}

test('large interactive PDFs are losslessly split and every file counts toward the budget', async t => {
  const { root, out } = await sandbox(t);
  const assets = join(out, 'assets');
  await mkdir(assets, { recursive: true });
  const MiB = 1024 ** 2;
  const source = await largeSample(25 * MiB, { count: 2, links: true });
  await put(root, 'interactive', 'large', source);
  const [menu] = await discover(root);
  const result = await compileMenu(menu, assets, 28);
  assert.equal(result.pdfSize, source.length);
  assert.equal(result.chunkSize, MiB);
  assert.equal(result.pages.length, 2);
  const dir = join(out, result.pdfUrl);
  assert.equal((await readdir(dir)).length, 26);
  const parts = [];
  for (let i = 0; i < 26; i++) {
    const part = await readFile(join(dir, `${i}.bin`));
    assert.equal(part.length, i < 25 ? MiB : source.length - 25 * MiB);
    parts.push(part);
  }
  assert.deepEqual(Buffer.concat(parts), source);
  assert.equal((await readdir(assets)).some(f => f.endsWith('.pdf')), false);
  await assert.rejects(compileMenu(menu, assets, 27), /file budget/i);
  await put(root, 'interactive', 'large', await largeSample(4 * MiB, { price: '9,50 €' }));
  assert.notEqual((await compileMenu(menu, assets)).pdfUrl, result.pdfUrl);
});

test('invalid and empty interactive PDFs identify the affected menu', async t => {
  const { root, out } = await sandbox(t);
  await mkdir(out);
  await put(root, 'interactive', 'casa', Buffer.from('not a PDF'));
  const [menu] = await discover(root);
  await assert.rejects(compileMenu(menu, out), /casa/);
  await put(root, 'interactive', 'casa', await sample({ count: 0 }));
  await assert.rejects(compileMenu(menu, out), /casa/);
});
