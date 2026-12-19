import { createHash } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import sharp from 'sharp';

export const pdfDir = dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')));
const width = 1440;
const maxHeight = 8000;

async function previewSegments(page) {
  const scale = width / page.getViewport({ scale: 1 }).width;
  const viewport = page.getViewport({ scale });
  const fullHeight = Math.round(viewport.height);
  if (fullHeight < 1) throw new Error('Invalid WebP dimensions');
  const segments = [];
  for (let offsetY = 0; offsetY < fullHeight; offsetY += maxHeight) {
    const height = Math.min(maxHeight, fullHeight - offsetY);
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    try {
      await page.render({
        canvasContext: ctx, viewport, transform: [1, 0, 0, 1, 0, -offsetY], background: '#fff'
      }).promise;
      const { data } = ctx.getImageData(0, 0, width, height);
      const bytes = await sharp(data, { raw: { width, height, channels: 4 } })
        .webp({ quality: 90, smartSubsample: true }).toBuffer();
      segments.push({ bytes, height });
    } finally {
      canvas.width = canvas.height = 1;
    }
  }
  page.cleanup();
  return segments;
}

export async function compileMenu({ slug, mode, file }, assetsDir) {
  async function publish(name, ext, data) {
    const hash = createHash('sha256').update(data).digest('hex').slice(0, 16);
    const filename = `${name}.${hash}.${ext}`;
    await writeFile(join(assetsDir, filename), data);
    return `/assets/${filename}`;
  }

  let task, number;
  try {
    if (mode === 'interactive' && (await stat(file)).size > 25 * 1024 ** 2) {
      throw new Error('PDF exceeds 25 MiB; compress it or use fast mode');
    }
    const source = await readFile(file);
    task = getDocument({
      data: new Uint8Array(source), stopAtErrors: true, verbosity: 0,
      onPassword: () => { throw new Error('Password-protected PDF'); },
      cMapUrl: `${pdfDir}/cmaps/`, standardFontDataUrl: `${pdfDir}/standard_fonts/`,
      wasmUrl: `${pdfDir}/wasm/`, iccUrl: `${pdfDir}/iccs/`
    });
    const doc = await task.promise;
    if (!doc.numPages) throw new Error('PDF has no pages');
    if ((await doc.getMetadata()).info.EncryptFilterName) throw new Error('Encrypted PDF');
    const pages = [];
    for (number = 1; number <= doc.numPages; number++) {
      const segments = await previewSegments(await doc.getPage(number));
      for (let segment = 0; segment < segments.length; segment++) {
        const { bytes, height } = segments[segment];
        const name = segments.length === 1 ? `${slug}-${number}` : `${slug}-${number}-${segment + 1}`;
        const src = await publish(name, 'webp', bytes);
        pages.push({ src, width, height });
      }
    }
    number = null;
    const pdfUrl = mode === 'interactive' ? await publish(slug, 'pdf', source) : null;
    return { slug, mode, pages, pdfUrl };
  } catch (error) {
    throw new Error(`${slug}/menu.pdf${number ? ` page ${number}` : ''}: ${error.message}`, { cause: error });
  } finally {
    await task?.destroy();
  }
}
