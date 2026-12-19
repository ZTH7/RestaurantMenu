import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { sandbox, sample, put } from './fixtures.mjs';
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
    assert.deepEqual(pages.map(p => [p.width, p.height]), [[1440, 960], [1440, 2160]]);
    assert.equal((await readdir(assets)).length, mode === 'fast' ? 2 : 3);
    for (const page of pages) {
      const image = sharp(await readFile(join(out, page.src)));
      const m = await image.metadata();
      assert.deepEqual([m.format, m.width, m.height], ['webp', page.width, page.height]);
      assert.ok((await image.stats()).channels[0].min < 40, 'must not be a blank white page');
    }
    if (mode === 'fast') assert.equal(pdfUrl, null);
    else assert.deepEqual(await readFile(join(out, pdfUrl)), await readFile(file));
  });
}

test('invalid, empty and oversize interactive PDFs identify the affected menu', async t => {
  const { root, out } = await sandbox(t);
  await mkdir(out);
  const file = await put(root, 'interactive', 'casa', Buffer.from('not a PDF'));
  const [menu] = await discover(root);
  await assert.rejects(compileMenu(menu, out), /casa/);
  await put(root, 'interactive', 'casa', await sample({ count: 0 }));
  await assert.rejects(compileMenu(menu, out), /casa/);
  await truncate(file, 25 * 1024 ** 2 + 1);
  await assert.rejects(compileMenu(menu, out), /casa.*25 MiB/);
});
