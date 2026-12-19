import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { PDFDocument, degrees, rgb } from 'pdf-lib';
import { sandbox, sample, put } from './fixtures.mjs';
import { discover } from '../scripts/menus.mjs';
import { compileMenu } from '../scripts/render.mjs';

test('rejects pages exceeding the remaining file budget before producing any strips', async t => {
  const { root, out } = await sandbox(t);
  await mkdir(out);
  await put(root, 'fast', 'long', await sample({ count: 1, pageHeight: 4000 }));
  const [menu] = await discover(root);
  await assert.rejects(compileMenu(menu, out, 2), /file budget/i);
  assert.deepEqual(await readdir(out), []);
});

test('interactive scans keep native pixels, original PDF and ordered strips', async t => {
  const { root, out } = await sandbox(t);
  const assets = join(out, 'assets');
  await mkdir(assets, { recursive: true });
  const pdf = await PDFDocument.create();
  const pixels = await sharp({ create: { width: 1743, height: 10000, channels: 3, background: '#772211' } })
    .composite([{ input: { create: { width: 1743, height: 200, channels: 3, background: '#11aa22' } }, gravity: 'south' }])
    .jpeg().toBuffer();
  const image = await pdf.embedJpg(pixels);
  pdf.addPage([871.5, 5000]).drawImage(image, { width: 871.5, height: 5000 });
  const file = await put(root, 'interactive', 'scan', await pdf.save());
  const [menu] = await discover(root);
  const result = await compileMenu(menu, assets);
  assert.equal(result.mode, 'interactive');
  assert.deepEqual(await readFile(join(out, result.pdfUrl)), await readFile(file));
  const [page] = result.pages;
  assert.deepEqual([page.width, page.height], [1743, 10000]);
  const bottom = sharp(await readFile(join(out, page.strips.at(-1).src)));
  assert.equal((await bottom.metadata()).width, 1743);
  const color = await bottom.extract({ left: 10, top: page.strips.at(-1).height - 10, width: 1, height: 1 }).raw().toBuffer();
  assert.ok(color[1] > 140 && color[0] < 50, 'last source rows are preserved');
});

test('only exact full-page images are extracted; overlays, rotation and margins use the page renderer', async t => {
  const { root, out } = await sandbox(t);
  await mkdir(out);
  const pdf = await PDFDocument.create();
  const pixels = await sharp({ create: { width: 800, height: 1200, channels: 3, background: '#772211' } }).jpeg().toBuffer();
  const image = await pdf.embedJpg(pixels);
  for (const type of ['scan', 'scan', 'overlay', 'rotation', 'margin']) {
    const page = pdf.addPage([400, 600]);
    page.drawImage(image, { width: 400, height: 600, x: type === 'margin' ? 30 : 0 });
    if (type === 'overlay') page.drawRectangle({ x: 0, y: 550, width: 50, height: 50, color: rgb(0, 0, 1) });
    if (type === 'rotation') page.setRotation(degrees(90));
  }
  await put(root, 'fast', 'mixed', await pdf.save());
  const [menu] = await discover(root);
  const { pages, pdfUrl } = await compileMenu(menu, out);
  assert.equal(pdfUrl, null);
  assert.deepEqual(pages.map(p => [p.width, p.height]), [[800,1200], [800,1200], [2160,3240], [2160,1440], [2160,3240]]);
  const corner = async i => sharp(await readFile(join(out, pages[i].strips[0].src.split('/').pop())))
    .extract({ left: 10, top: 10, width: 1, height: 1 }).raw().toBuffer();
  assert.ok((await corner(2))[2] > 240, 'blue overlay remains visible');
  assert.ok((await corner(4))[0] > 240, 'left margin remains white');
});

test('splits an over-height PDF page into ordered WebP segments', async t => {
  const { root, out } = await sandbox(t);
  const assets = join(out, 'assets');
  await mkdir(assets, { recursive: true });
  await put(root, 'fast', 'long', await sample({ count: 1, pageWidth: 400, pageHeight: 4000 }));
  const [menu] = await discover(root);
  const { pages } = await compileMenu(menu, assets);
  assert.equal(pages.length, 1);
  const [{ strips, width, height }] = pages;
  assert.deepEqual([width, height], [2160, 21600]);
  assert.ok(strips.length > 1);
  assert.ok(strips[0].height <= 1536, 'the first slice stays small on very long covers');
  assert.deepEqual((await readdir(assets)).sort(), strips.map(s => s.src.split('/').pop()).sort());
  let nextY = 0;
  for (const strip of strips) {
    assert.equal(strip.offsetY, nextY);
    assert.ok(strip.height > 0 && strip.height <= 3840);
    const metadata = await sharp(await readFile(join(out, strip.src))).metadata();
    assert.deepEqual([metadata.format, metadata.width, metadata.height], ['webp', width, strip.height]);
    nextY += strip.height;
  }
  assert.equal(nextY, height);
});
