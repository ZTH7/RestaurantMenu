import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import sharp from 'sharp';

export const pdfDir = dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')));
const width = 1440;
const maxHeight = 2560;
const MiB = 1024 ** 2;
const fingerprint = data => createHash('sha256').update(data).digest('hex').slice(0, 16);

const imageOps = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject]);
const scanOps = new Set([...imageOps, OPS.save, OPS.restore, OPS.transform, OPS.dependency]);

async function pageDisplay(page) {
  const { fnArray, argsArray } = await page.getOperatorList();
  // Be conservative: text or vector drawing must not silently lose the PDF reader.
  const staticOnly = fnArray.some(op => imageOps.has(op)) && fnArray.every(op => scanOps.has(op))
    && !(await page.getAnnotations({ intent: 'display' })).some(item => item.subtype === 'Link');
  // Cropping a canvas doesn't prevent decoding the entire embedded bitmap.
  const largeImage = fnArray.some((op, i) => {
    const args = argsArray[i];
    if (op === OPS.paintImageXObject) return args[1] * args[2] > 16_000_000;
    if (op === OPS.paintImageMaskXObject || op === OPS.paintInlineImageXObject) {
      return args[0].width * args[0].height > 16_000_000;
    }
    return false;
  });
  return { staticOnly, previewOnly: staticOnly || largeImage };
}

async function previewPage(page, name, publish, remaining, interactive) {
  const scale = width / page.getViewport({ scale: 1 }).width;
  const viewport = page.getViewport({ scale });
  const fullHeight = Math.round(viewport.height);
  if (!Number.isSafeInteger(fullHeight) || fullHeight < 1) throw new Error('Invalid WebP dimensions');
  const firstHeight = fullHeight <= maxHeight ? fullHeight : (page.pageNumber === 1 ? 1536 : maxHeight);
  const count = 1 + Math.ceil((fullHeight - firstHeight) / maxHeight);
  if (count > remaining) throw new Error('Pages file budget exceeded');
  const strips = [];
  try {
    const display = interactive ? await pageDisplay(page) : {};
    for (let i = 0; i < count; i++) {
      const offsetY = i === 0 ? 0 : firstHeight + (i - 1) * maxHeight;
      const height = i === 0 ? firstHeight : Math.min(maxHeight, fullHeight - offsetY);
      const canvas = createCanvas(width, height);
      try {
        await page.render({ canvas, viewport, transform: [1, 0, 0, 1, 0, -offsetY], background: '#fff' }).promise;
        const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
        const bytes = await sharp(data, { raw: { width, height, channels: 4 } })
          .webp({ quality: 90, smartSubsample: true }).toBuffer();
        const key = fullHeight > maxHeight ? `${name}-${strips.length + 1}` : name;
        strips.push({ src: await publish(key, 'webp', bytes), offsetY, height });
      } finally {
        canvas.width = canvas.height = 1;
      }
    }
    return { width, height: fullHeight, strips, ...display };
  } finally {
    page.cleanup();
  }
}

export async function compileMenu({ slug, mode, file }, assetsDir, remaining = 20_000) {
  async function publish(name, ext, data) {
    const filename = `${name}.${fingerprint(data)}.${ext}`;
    await writeFile(join(assetsDir, filename), data);
    return `/assets/${filename}`;
  }

  let task, number;
  try {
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
      const page = await doc.getPage(number);
      const preview = await previewPage(page, `${slug}-${number}`, publish, remaining, mode === 'interactive');
      remaining -= preview.strips.length;
      pages.push(preview);
    }
    number = null;
    if (mode === 'interactive' && pages.every(page => page.staticOnly)) {
      console.log(`/${slug}: image-only PDF, serving WebP without the reader`);
      mode = 'fast';
    }
    if (mode === 'fast') return { slug, mode, pages, pdfUrl: null };

    const pdfSize = source.length;
    const chunkSize = pdfSize > 4 * MiB ? MiB : 0;
    const pdfFiles = chunkSize ? Math.ceil(pdfSize / chunkSize) : 1;
    if (pdfFiles > remaining) throw new Error('Pages file budget exceeded');
    let pdfUrl;
    if (!chunkSize) {
      pdfUrl = await publish(slug, 'pdf', source);
    } else {
      const name = `${slug}.${fingerprint(source)}-${chunkSize}`;
      const dir = join(assetsDir, name);
      await mkdir(dir, { recursive: true });
      for (let i = 0; i < pdfFiles; i++) {
        await writeFile(join(dir, `${i}.bin`), source.subarray(i * chunkSize, (i + 1) * chunkSize));
      }
      pdfUrl = `/assets/${name}/`;
    }
    return { slug, mode, pages, pdfUrl, pdfSize, chunkSize, pdfFiles };
  } catch (error) {
    throw new Error(`${slug}/menu.pdf${number ? ` page ${number}` : ''}: ${error.message}`, { cause: error });
  } finally {
    await task?.destroy();
  }
}
