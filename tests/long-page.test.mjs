import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { sandbox, sample, put } from './fixtures.mjs';
import { discover } from '../scripts/menus.mjs';
import { compileMenu } from '../scripts/render.mjs';

test('splits an over-height PDF page into ordered WebP segments', async t => {
  const { root, out } = await sandbox(t);
  const assets = join(out, 'assets');
  await mkdir(assets, { recursive: true });
  await put(root, 'fast', 'long', await sample({ count: 1, pageWidth: 400, pageHeight: 4000 }));
  const [menu] = await discover(root);
  const result = await compileMenu(menu, assets);
  assert.equal(result.pages.length, 2);
  assert.deepEqual(result.pages.map(page => page.width), [1440, 1440]);
  assert.ok(result.pages.every(page => page.height <= 16383));
  assert.deepEqual((await readdir(assets)).sort(), result.pages.map(page => page.src.split('/').pop()).sort());
  for (const page of result.pages) {
    const metadata = await sharp(await readFile(join(out, page.src))).metadata();
    assert.equal(metadata.format, 'webp');
    assert.deepEqual([metadata.width, metadata.height], [page.width, page.height]);
  }
});
