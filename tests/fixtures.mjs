import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { PDFDocument, PDFName, PDFString, degrees } from 'pdf-lib';

// Keep real page resources and xref entries but separate them by unused bytes.
export async function largeSample(paddingBytes, options = {}) {
  const pdf = await PDFDocument.load(await sample(options));
  const padding = pdf.context.register(pdf.context.stream(new Uint8Array(paddingBytes)));
  pdf.catalog.set(PDFName.of('TestData'), padding);
  return Buffer.from(await pdf.save());
}

export async function sample({ count = 2, price = '8,50 €', rotated = false, links = false,
  pageWidth = 400, pageHeight = 600, firstHeight = pageHeight } = {}) {
  const pdf = await PDFDocument.create();
  for (let i = 1; i <= count; i++) {
    const page = pdf.addPage([pageWidth, i === 1 ? firstHeight : pageHeight]);
    if (rotated && i === 1) page.setRotation(degrees(90));
    page.drawRectangle({ x: 380, y: 0, width: 20, height: 20 });
    if (rotated && links && i === 2) continue; // Graphics-only page.
    page.drawText(`Piña   ${price}`, { x: 24, y: 540, size: 18 });
    page.drawText(i === count ? 'Postres' : `Carta ${i}`, { x: 24, y: 500 });
  }
  if (links) {
    const urls = [null, 'https://example.org/', 'mailto:x@example.org', 'tel:+34000000000', 'javascript:void(0)', 'https://hidden.example/'];
    const annotations = urls.map((uri, i) => pdf.context.register(pdf.context.obj({
      Type: 'Annot', Subtype: 'Link', F: i === 5 ? 2 : 0, Rect: [20, 100 + i * 50, 120, 130 + i * 50], Border: [0, 0, 0],
      ...(uri ? { A: { Type: 'Action', S: 'URI', URI: PDFString.of(uri) } }
        : { Dest: [pdf.getPage(count - 1).ref, 'Fit'] })
    })));
    for (const ref of annotations) pdf.getPage(0).node.addAnnot(ref);
  }
  return pdf.save({ addDefaultPage: false });
}
import { join } from 'node:path';

export async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), 'menu-test-'));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  t?.after(cleanup);
  const root = join(dir, 'menus');
  for (const mode of ['fast', 'interactive']) {
    await mkdir(join(root, mode), { recursive: true });
    await writeFile(join(root, mode, '.gitkeep'), '');
  }
  return { root, out: join(dir, 'dist'), cleanup };
}

export async function put(root, mode, slug, bytes = Buffer.of(1)) {
  const dir = join(root, mode, slug);
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'menu.pdf');
  await writeFile(file, bytes);
  return file;
}
