import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { sandbox, sample, put } from './fixtures.mjs';
import { discover } from '../scripts/menus.mjs';
import { compileMenu } from '../scripts/render.mjs';
import { PDFDocument } from 'pdf-lib';
import { menuHtml } from '../scripts/html.mjs';

test('rejects pages exceeding the remaining file budget before producing any strips', async t => {
  const { root, out } = await sandbox(t);
  await mkdir(out);
  await put(root, 'fast', 'long', await sample({ count: 1, pageHeight: 4000 }));
  const [menu] = await discover(root);
  await assert.rejects(compileMenu(menu, out, 2), /file budget/i);
  assert.deepEqual(await readdir(out), []);
});

test('oversized source raster stays readable without loading the PDF on mobile', async t => {
  const { root, out } = await sandbox(t);
  await mkdir(out);
  const pdf = await PDFDocument.create();
  const pixels = await sharp({ create: { width: 4001, height: 4000, channels: 3, background: '#772211' } }).jpeg().toBuffer();
  const image = await pdf.embedJpg(pixels);
  pdf.addPage([400, 400]).drawImage(image, { width: 400, height: 400 });
  const file = await put(root, 'interactive', 'scan', await pdf.save());
  await truncate(file, 25 * 1024 ** 2 + 1);
  const [menu] = await discover(root);
  const result = await compileMenu(menu, out);
  assert.equal(result.pdfUrl, null);
  assert.doesNotMatch(menuHtml(result, '/assets/reader/'), /<script|data-pdf/);
  assert.equal((await readdir(out)).length, 1);
  const img = sharp(await readFile(join(out, result.pages[0].strips[0].src.split('/').pop())));
  assert.ok((await img.stats()).channels[0].mean < 150);

  // A scan with an OCR text layer is not a plain image. Preserve its interaction.
  const annotated = await PDFDocument.load(await pdf.save());
  annotated.getPage(0).drawText('Gazpacho', { x: 20, y: 100 });
  await put(root, 'interactive', 'scan', await annotated.save());
  const withText = await compileMenu(menu, out);
  assert.ok(withText.pdfUrl);
  assert.match(menuHtml(withText, '/assets/reader/'), /data-preview-only/);
});

test('a multi-page scan skips the reader, but a later text page keeps the document interactive', async t => {
  const { root, out } = await sandbox(t);
  await mkdir(out);
  const pdf = await PDFDocument.create();
  const pixels = await sharp({ create: { width: 80, height: 120, channels: 3, background: '#772211' } }).jpeg().toBuffer();
  const image = await pdf.embedJpg(pixels);
  for (const h of [500, 600]) pdf.addPage([400, h]).drawImage(image, { width: 400, height: h });
  await put(root, 'interactive', 'multi', await pdf.save());
  const [menu] = await discover(root);
  const scan = await compileMenu(menu, out);
  assert.equal(scan.pdfUrl, null);
  assert.equal(scan.pages.length, 2);

  pdf.addPage([400, 600]).drawText('Postres', { x: 50, y: 300 });
  await put(root, 'interactive', 'multi', await pdf.save());
  const mixed = await compileMenu(menu, out);
  assert.ok(mixed.pdfUrl);
  assert.deepEqual(mixed.pages.map(p => p.staticOnly), [true, true, false]);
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
  assert.deepEqual([width, height], [1440, 14400]);
  assert.ok(strips.length > 1);
  assert.ok(strips[0].height <= 1536, 'the first slice stays small on very long covers');
  assert.deepEqual((await readdir(assets)).sort(), strips.map(s => s.src.split('/').pop()).sort());
  let nextY = 0;
  for (const strip of strips) {
    assert.equal(strip.offsetY, nextY);
    assert.ok(strip.height > 0 && strip.height <= 2560);
    const metadata = await sharp(await readFile(join(out, strip.src))).metadata();
    assert.deepEqual([metadata.format, metadata.width, metadata.height], ['webp', width, strip.height]);
    nextY += strip.height;
  }
  assert.equal(nextY, height);
});
