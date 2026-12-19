import { test, expect } from '@playwright/test';
import { build } from '../scripts/build.mjs';
import { put, sample, sandbox } from './fixtures.mjs';
import { serve } from './server.mjs';

let tmp, server, url;
test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3,
  channel: process.env.PLAYWRIGHT_CHANNEL });
test.beforeAll(async () => {
  tmp = await sandbox();
  const pdf = await sample({ count: 12, links: true });
  await put(tmp.root, 'fast', 'casa', pdf);
  await put(tmp.root, 'interactive', 'sol', pdf);
  await put(tmp.root, 'interactive', 'mar', await sample({ links: true, rotated: true }));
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
  await expect.poll(() => img.evaluate(i => i.naturalWidth)).toBe(1440);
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
  await expect(page.locator('a[href^="javascript:"]')).toHaveCount(0);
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

test('fast scroll and rotation replace the correct canvas and release distant ones', async ({ page }) => {
  await page.goto(url);
  const first = page.locator('#page-1 canvas');
  await expect(first).toBeVisible();
  const end = page.locator('#page-12 canvas');
  await expect(end).toHaveCount(0);
  await readPage(page, 12);
  await page.setViewportSize({ width: 844, height: 390 });
  await readPage(page, 12);
  await expect(end).toBeVisible();
  await expect(first).toHaveCount(0);
  await expect.poll(() => end.evaluate(c => c.width)).toBeGreaterThan(1170);
  expect(await end.evaluate(c => c.width * c.height)).toBeLessThanOrEqual(4_000_000);
  await readPage(page, 1);
  await expect(first).toHaveCount(1);
});
