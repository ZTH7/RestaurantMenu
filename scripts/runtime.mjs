import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { pdfDir } from './render.mjs';

// Fingerprint the whole reader so relative imports, fonts and Worker stay in sync.
export async function copyRuntime(assetsDir) {
  const dir = join(assetsDir, 'reader');
  await mkdir(dir);
  for (const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    await cp(join(pdfDir, 'legacy/build', file), join(dir, file));
  }
  for (const name of ['LICENSE', 'cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    await cp(join(pdfDir, name), join(dir, name), { recursive: true });
  }
  for (const file of ['viewer.mjs', 'viewer.css', 'layers.mjs']) {
    await cp(new URL(`../src/${file}`, import.meta.url), join(dir, file));
  }
  const hash = createHash('sha256');
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries.filter(e => e.isFile()).map(e => join(e.parentPath, e.name));
  for (const file of files.sort()) {
    hash.update(file.slice(dir.length).replaceAll('\\', '/')).update(await readFile(file));
  }
  const name = `reader-${hash.digest('hex').slice(0, 16)}`;
  await rename(dir, join(assetsDir, name));
  return `/assets/${name}/`;
}
