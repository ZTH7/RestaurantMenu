import { test, expect } from '@playwright/test';
import { build } from '../scripts/build.mjs';
import { put, sample, largeSample, sandbox } from './fixtures.mjs';
import { serve } from './server.mjs';

let tmp, server, url;
test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3,
  channel: process.env.PLAYWRIGHT_CHANNEL });
test.beforeAll(async () => {
  test.setTimeout(120_000); // Build all high-resolution fixtures once, before the browser tests.
  tmp = await sandbox();
  const pdf = await sample({ count: 12, links: true });
  await put(tmp.root, 'fast', 'casa', pdf);
  await put(tmp.root, 'interactive', 'sol', pdf);
  await put(tmp.root, 'interactive', 'mar', await sample({ links: true, rotated: true }));
  await put(tmp.root, 'interactive', 'largo', await sample({ links: true, firstHeight: 5000 }));
  await put(tmp.root, 'interactive', 'big', await largeSample(26 * 1024 ** 2, { count: 6, links: true }));
  await build(tmp.root, tmp.out);
  server = await serve(tmp.out);
  url = `${server.origin}/sol`;
});
test.afterAll(async () => {
  await server?.close();
  await tmp?.cleanup();
});

async function readPage(page, number) {
  const img = page.locator(`#page-${number} img`);
  await img.scrollIntoViewIfNeeded();
  await expect.poll(() => img.evaluate(i => i.naturalWidth)).toBe(2160);
}

test('fast is full width, lazy loads and never requests PDF or scripts', async ({ page }) => {
  const requests = [];
  page.on('request', req => requests.push(new URL(req.url()).pathname));
  await page.goto(`${server.origin}/casa`);
  expect(await page.locator('#page-1 img').boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 585 });
  expect(requests).not.toContain(await page.locator('#page-12 img').getAttribute('src'));
  await readPage(page, 12);
  expect(requests.filter(p => /reader-|\.mjs|\.pdf$/.test(p))).toEqual([]);
});

for (const blocked of ['javascript', 'viewer.mjs', 'pdf.worker.min.mjs', '.pdf']) {
  test(`complete previews when ${blocked} is unavailable`, async ({ browser }) => {
    const page = await browser.newPage({ javaScriptEnabled: blocked !== 'javascript' });
    try {
      if (blocked !== 'javascript') await page.route(`**/*${blocked}`, route => route.abort());
      await page.goto(url);
      await readPage(page, 12);
      await expect(page.locator('iframe, embed, object')).toHaveCount(0);
    } finally {
      await page.close();
    }
  });
}

test('interactive reader waits for the first preview, but not indefinitely', async ({ page }) => {
  const pending = Promise.withResolvers();
  const requests = [];
  page.on('request', r => { if (/pdf\.min\.mjs$|\.pdf$/.test(r.url())) requests.push(r.url()); });
  await page.route('**/sol-1.*.webp', async route => { await pending.promise; await route.continue(); });
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(requests).toEqual([]);
    await expect(page.locator('#page-1 canvas')).toBeVisible();
  } finally { pending.resolve(); }
});

test('range-capable servers do not trigger fetching unused PDF bytes', async ({ page }) => {
  const bytes = await largeSample(2_200_000, { count: 12, links: true });
  const ranges = [];
  await page.route('**/*.pdf', async route => {
    const range = route.request().headers().range;
    const headers = { 'Accept-Ranges': 'bytes', 'Content-Type': 'application/pdf' };
    if (!range) return route.fulfill({ headers: { ...headers, 'Content-Length': String(bytes.length) }, body: bytes });
    const [, start, end] = range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
    ranges.push([start, end]);
    await route.fulfill({ status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${bytes.length}` },
      body: bytes.subarray(start, end + 1) });
  });
  await page.goto(url);
  await expect(page.locator('#page-1 canvas')).toBeVisible();
  await expect(page.locator('#page-12 .textLayer')).toContainText('Postres');
  expect(ranges.length).toBeGreaterThan(0);
  expect(ranges.some(([a,b]) => a <= 1_100_000 && b >= 1_100_000)).toBe(false);
});

test('static chunks on a 200-only server support page jumps without fetching unused bytes', async ({ page }) => {
  const requests = [];
  page.on('request', r => requests.push(new URL(r.url()).pathname));
  await page.goto(`${server.origin}/big`);
  await expect(page.locator('#page-1 canvas')).toBeVisible();
  await expect(page.locator('#page-1 .textLayer')).toContainText('Piña');
  await expect(page.locator('#page-6 canvas')).toHaveCount(0);
  await page.locator('a[href="#page-6"]').click();
  await expect(page.locator('#page-6 canvas')).toBeInViewport();
  await expect(page.locator('#page-6 .textLayer')).toContainText('Postres');
  const parts = requests.filter(p => p.endsWith('.bin'));
  expect(parts.some(p => p.endsWith('/0.bin'))).toBe(true);
  expect(parts.some(p => p.endsWith('/26.bin'))).toBe(true);
  expect(parts.some(p => p.endsWith('/12.bin'))).toBe(false);
  expect(parts.length).toBeLessThan(6);
  expect(new Set(parts).size).toBe(parts.length);
  expect(requests.some(p => p.endsWith('.pdf'))).toBe(false);
});

for (const index of [0, 26]) {
  test(`a missing static chunk (${index}) leaves the whole preview readable`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route(`**/${index}.bin`, r => r.fulfill({ status: 404 }));
    const fallback = page.waitForEvent('console', {
      predicate: message => message.text().includes(`PDF chunk ${index}: HTTP 404`), timeout: 5000
    });
    await page.goto(`${server.origin}/big`);
    await fallback;
    await readPage(page, 6);
    await expect(page.locator('canvas')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('read the next preview before PDF delivery without layout shift', async ({ page }) => {
  const gate = Promise.withResolvers();
  await page.route('**/*.pdf', async route => { await gate.promise; await route.continue(); });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await readPage(page, 2);
  const top = () => page.locator('#page-2').evaluate(el => el.offsetTop);
  const before = await top();
  gate.resolve();
  await expect(page.locator('#page-1 canvas')).toBeVisible();
  expect(Math.abs(await top() - before)).toBeLessThanOrEqual(1);
});

test('selectable text, distant page search and safe PDF links', async ({ page }) => {
  await page.goto(url);
  const text = page.locator('#page-1 .textLayer');
  await expect(text).toContainText('Piña');
  await text.selectText();
  expect(await page.evaluate(() => getSelection().toString())).toContain('8,50 €');
  await expect(page.locator('#page-12 .textLayer')).toContainText('Postres');
  await expect(page.locator('#page-12 canvas')).toHaveCount(0);
  await expect(page.locator('a[href^="javascript:"],a[href*="hidden.example"]')).toHaveCount(0);
  await expect(page.locator('a[href^="https:"]')).toHaveAttribute('rel', /noopener/);
  await expect(page.locator('a[href^="mailto:"],a[href^="tel:"]')).toHaveCount(2);
  await page.locator('a[href="#page-12"]').click();
  await expect(page.locator('#page-12 canvas')).toBeInViewport();
});

test('rotated link geometry scales and graphics-only pages have no invented text', async ({ page }) => {
  await page.goto(`${server.origin}/mar`);
  const link = page.locator('a[href="#page-2"]');
  await expect(link).toBeVisible();
  for (const width of [390, 780]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(async () => {
      const { x, y, width: w, height: h } = await link.boundingBox();
      return Math.hypot(x + w/2 - 115 * width/600, y + h/2 - 70 * width/600);
    }).toBeLessThan(1);
  }
  await expect(page.locator('#page-2 canvas')).toBeVisible();
  await expect(page.locator('#page-2 .textLayer span')).toHaveCount(0);
});

test('long first page renders only nearby strips and keeps text, links and page 2 aligned', async ({ page }) => {
  const errors = [];
  page.on('console', msg => { if (msg.text().includes('Invalid page request')) errors.push(msg.text()); });
  await page.goto(`${server.origin}/largo`);
  const first = page.locator('#page-1');
  await expect(first.locator('canvas').first()).toBeVisible();
  await expect(page.locator('main > section')).toHaveCount(2);
  const images = first.locator('img');
  expect(await images.count()).toBeGreaterThan(1);
  expect(await first.locator('canvas').count()).toBeLessThan(await images.count());
  expect((await first.boundingBox()).height).toBeCloseTo(4875, 0);
  await expect(first.locator('.textLayer')).toHaveCount(1);
  await expect(page.locator('#page-2 .textLayer')).toContainText('Postres');
  await images.last().scrollIntoViewIfNeeded();
  const last = images.last().locator('..').locator('canvas');
  await expect(last).toBeVisible();
  // The black square at the bottom right of the PDF must be in this strip, not scaled into strip one.
  expect(await last.evaluate(c => c.getContext('2d').getImageData(c.width - 5, c.height - 5, 1, 1).data[0])).toBeLessThan(40);
  await expect(images.first().locator('..').locator('canvas')).toHaveCount(1);
  const link = first.locator('a[href="#page-2"]');
  const box = await link.boundingBox();
  expect(Math.abs(box.y + box.height / 2 - (await first.boundingBox()).y - 4885 * 390 / 400)).toBeLessThan(1);
  await link.click();
  await expect(page.locator('#page-2 canvas')).toBeInViewport();
  expect(errors).toEqual([]);
});

test('fast scrolling preserves painted pages and rotation redraws only when needed', async ({ page }) => {
  await page.goto(url);
  const first = page.locator('#page-1 canvas');
  await expect(first).toBeVisible();
  expect(await first.evaluate(c => c.width)).toBeGreaterThanOrEqual(2160);
  const end = page.locator('#page-12 canvas');
  await expect(end).toHaveCount(0);
  await readPage(page, 12);
  await page.setViewportSize({ width: 844, height: 390 });
  await readPage(page, 12);
  await expect(end).toBeVisible();
  await expect(first).toHaveCount(1);
  await expect.poll(() => end.evaluate(c => c.width)).toBeGreaterThanOrEqual(2532);
  expect(await end.evaluate(c => c.width * c.height)).toBeLessThanOrEqual(16_000_000);
  await readPage(page, 1);
  await expect(first).toHaveCount(1);
});
