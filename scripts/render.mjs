import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument, ImageKind, OPS, Util } from 'pdfjs-dist/legacy/build/pdf.mjs';
import sharp from 'sharp';

export const pdfDir = dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')));
const maxHeight = 3840;
const MiB = 1024 ** 2;
const fingerprint = data => createHash('sha256').update(data).digest('hex').slice(0, 16);

// Only extract pixels if one upright RGB image covers the entire visible page.
async function fullPageImage(page) {
  if (page.rotate) return;
  const { fnArray, argsArray } = await page.getOperatorList();
  let matrix = [1, 0, 0, 1, 0, 0];
  let ref;
  for (const [i, op] of fnArray.entries()) {
    if (op === OPS.dependency || (i === 0 && op === OPS.save) || (i === fnArray.length - 1 && op === OPS.restore)) continue;
    if (ref) return;
    if (op === OPS.transform) matrix = Util.transform(matrix, argsArray[i]);
    else if (op === OPS.paintImageXObject) [ref] = argsArray[i];
    else return;
  }
  const [x, y, right, top] = page.view;
  const box = [right - x, 0, 0, top - y, x, y];
  if (!ref || !box.every((v, i) => Math.abs(v - matrix[i]) < 0.01)) return;
  const objects = ref.startsWith('g_') ? page.commonObjs : page.objs;
  const image = await new Promise(resolve => objects.get(ref, resolve));
  if (image?.kind !== ImageKind.RGB_24BPP || image.width > 16383) return;
  if (Math.abs(image.width * box[3] / box[0] - image.height) > 0.5) return;
  return image;
}

async function renderStrip(page, viewport, width, height, offsetY) {
  const canvas = createCanvas(width, height);
  try {
    await page.render({ canvas, viewport, transform: [1, 0, 0, 1, 0, -offsetY], background: '#fff' }).promise;
    return canvas.getContext('2d').getImageData(0, 0, width, height).data;
  } finally {
    canvas.width = canvas.height = 1;
  }
}

async function previewPage(page, name, publish, remaining) {
  try {
    const image = await fullPageImage(page);
    const width = image?.width ?? 2160;
    const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
    const fullHeight = image?.height ?? Math.round(viewport.height);
    if (!Number.isSafeInteger(fullHeight) || fullHeight < 1) throw new Error('Invalid WebP dimensions');
    const firstHeight = fullHeight <= maxHeight ? fullHeight : (page.pageNumber === 1 ? 1536 : maxHeight);
    const count = 1 + Math.ceil((fullHeight - firstHeight) / maxHeight);
    if (count > remaining) throw new Error('Pages file budget exceeded');
    const strips = [];
    for (let i = 0; i < count; i++) {
      const offsetY = i === 0 ? 0 : firstHeight + (i - 1) * maxHeight;
      const height = i === 0 ? firstHeight : Math.min(maxHeight, fullHeight - offsetY);
      const data = image
        ? image.data.subarray(offsetY * width * 3, (offsetY + height) * width * 3)
        : await renderStrip(page, viewport, width, height, offsetY);
      const bytes = await sharp(data, { raw: { width, height, channels: image ? 3 : 4 } })
        .webp({ quality: 96, smartSubsample: true }).toBuffer();
      const key = count > 1 ? `${name}-${i + 1}` : name;
      strips.push({ src: await publish(key, 'webp', bytes), offsetY, height });
    }
    return { width, height: fullHeight, strips };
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
      const preview = await previewPage(page, `${slug}-${number}`, publish, remaining);
      remaining -= preview.strips.length;
      pages.push(preview);
    }
    number = null;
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
