import { lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { discover } from './menus.mjs';
import { compileMenu } from './render.mjs';
import { copyRuntime } from './runtime.mjs';
import { menuHtml, notFoundHtml } from './html.mjs';

const headers = '/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n';

export function checkOutput(files) {
  if (files.length > 20_000) throw new Error('Pages: more than 20000 files');
  const large = files.find(file => file.size > 25 * 1024 ** 2);
  if (large) throw new Error(`${large.path} exceeds 25 MiB. Compress it or use fast mode.`);
}

export async function build(root, out) {
  const start = performance.now();
  const menus = await discover(root);
  // Only the sibling dist directory belongs to this builder.
  if (resolve(out) !== resolve(dirname(root), 'dist') || resolve(out) === resolve(root)) {
    throw new Error(`Unsafe output directory: ${out}`);
  }
  const existing = await lstat(out).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing && !existing.isDirectory()) throw new Error(`Invalid output: ${out}`);
  if (existing && (await readdir(out)).length) {
    const previous = await readFile(join(out, '_headers'), 'utf8').catch(() => null);
    if (previous !== headers) throw new Error(`Unrecognized output directory: ${out}`);
  }

  const temp = `${out}.building-${process.pid}-${Date.now()}`;
  const assets = join(temp, 'assets');
  await rm(temp, { recursive: true, force: true });
  await mkdir(menus.length ? assets : temp, { recursive: true });
  try {
    await writeFile(join(temp, '404.html'), notFoundHtml());
    await writeFile(join(temp, '_headers'), headers);

    let runtime = null;
    let remaining = 20_000 - 2 - menus.length; // 404, headers and one HTML file per menu
    let pages = 0;
    for (const menu of menus) {
      const result = await compileMenu(menu, assets, remaining);
      for (const page of result.pages) remaining -= page.strips.length;
      if (result.pdfUrl) {
        remaining -= result.pdfFiles;
        if (!runtime) {
          runtime = await copyRuntime(assets);
          const entries = await readdir(join(temp, runtime), { recursive: true, withFileTypes: true });
          remaining -= entries.filter(entry => entry.isFile()).length;
        }
      }
      await writeFile(join(temp, `${menu.slug}.html`), menuHtml(result, runtime));
      pages += result.pages.length;
      const first = await stat(join(temp, result.pages[0].strips[0].src));
      console.log(`/${menu.slug}: ${result.pages.length} pages, first image ${Math.ceil(first.size / 1024)} KiB`);
    }

    const files = [];
    for (const path of await readdir(temp, { recursive: true })) {
      const info = await stat(join(temp, path));
      if (info.isFile()) files.push({ path, size: info.size });
    }
    checkOutput(files);
    const seconds = (performance.now() - start) / 1000;
    const largest = Math.max(...files.map(f => f.size));
    console.log(`${pages} pages, ${files.length} files, largest ${largest} bytes, ${seconds.toFixed(2)}s`);
    if (files.length >= 16_000 || seconds >= 960) console.warn('Approaching Cloudflare Pages free limits');

    const backup = `${out}.previous-${process.pid}-${Date.now()}`;
    if (existing) await rename(out, backup);
    try {
      await rename(temp, out);
    } catch (error) {
      if (existing) await rename(backup, out).catch(() => {});
      throw error;
    }
    if (existing) await rm(backup, { recursive: true, force: true });
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
}

if (import.meta.main) {
  try {
    await build(resolve('menus'), resolve('dist'));
  } catch (error) {
    const message = String(error.message).replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ');
    console.error(`Build failed: ${message}`);
    process.exitCode = 1;
  }
}
