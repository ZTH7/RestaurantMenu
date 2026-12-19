import { createLayers } from './layers.mjs';

const asset = path => new URL(path, import.meta.url).href;

// PDF.js groups adjacent range requests. Serve them from immutable static files,
// even if the host only responds with 200 and doesn't implement HTTP Range.
async function openDocument(pdfjs, { pdf, size, chunkSize }) {
  const options = {
    disableAutoFetch: true, disableStream: true,
    cMapUrl: asset('cmaps/'), standardFontDataUrl: asset('standard_fonts/'),
    wasmUrl: asset('wasm/'), iccUrl: asset('iccs/')
  };
  if (!chunkSize) {
    return pdfjs.getDocument({ ...options, url: pdf, rangeChunkSize: 256 * 1024 }).promise;
  }

  const length = Number(size);
  const step = Number(chunkSize);
  const controller = new AbortController();
  async function read(index) {
    const response = await fetch(`${pdf}${index}.bin`, { signal: controller.signal });
    if (!response.ok) throw new Error(`PDF chunk ${index}: HTTP ${response.status}`);
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.length !== Math.min(step, length - index * step)) throw new Error(`Invalid PDF chunk ${index}`);
    return data;
  }

  const range = new pdfjs.PDFDataRangeTransport(length, await read(0), true);
  const failure = Promise.withResolvers();
  // Own the worker for this transport so a missing chunk can stop it even during startup.
  const port = new Worker(asset('pdf.worker.min.mjs'), { type: 'module' });
  const worker = pdfjs.PDFWorker.create({ port });
  const stop = () => {
    controller.abort();
    port.terminate();
    worker.destroy();
  };
  range.abort = stop;
  range.requestDataRange = async (begin, end) => {
    try {
      const bytes = new Uint8Array(end - begin);
      const reads = [];
      for (let pos = begin; pos < end; pos += step) {
        reads.push(read(pos / step).then(data => bytes.set(data, pos - begin)));
      }
      await Promise.all(reads);
      if (!controller.signal.aborted) range.onDataRange(begin, bytes);
    } catch (error) {
      if (controller.signal.aborted) return;
      stop();
      failure.reject(error);
    }
  };
  port.addEventListener('error', () => failure.reject(new Error('PDF worker unavailable')), { once: true });
  const task = pdfjs.getDocument({ ...options, range, rangeChunkSize: step, worker });
  try {
    return await Promise.race([task.promise, failure.promise]);
  } catch (error) {
    stop();
    throw error;
  }
}

async function start(main) {
  const sections = [...main.children];
  const strips = [...main.querySelectorAll('.strip')];
  const pageNumbers = new Map(sections.map((section, i) => [section, i + 1]));
  for (const img of main.querySelectorAll('img')) {
    const retry = () => {
      const link = document.createElement('a');
      link.className = 'retry';
      link.href = location.href;
      link.textContent = 'No se pudo cargar esta página. Recargar';
      img.after(link);
    };
    if (img.complete && !img.naturalWidth) retry();
    else img.addEventListener('error', retry, { once: true });
  }

  // Give the preview the connection first, but recover if it stalls or fails.
  await Promise.race([
    main.querySelector('img').decode().catch(() => {}),
    new Promise(resolve => setTimeout(resolve, 1200))
  ]);
  const pdfjs = await import('./pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = asset('pdf.worker.min.mjs');
  const doc = await openDocument(pdfjs, main.dataset);

  // Tiles are rendered independently; text and links belong to the whole PDF page.
  const layers = createLayers(pdfjs, doc, sections);
  let fillingText = false;
  const near = new Set();
  const visible = new Set();
  const done = new Set();
  let active;
  async function drawStrip(job, number) {
    const { strip } = job;
    const page = await doc.getPage(number);
    if (job.cancelled) return;
    const base = page.getViewport({ scale: 1 });
    const fullHeight = Number(strip.parentElement.dataset.height);
    const top = Number(strip.dataset.y) / fullHeight;
    const img = strip.querySelector('img');
    const fraction = Number(img.getAttribute('height')) / fullHeight;
    const ratio = base.height * fraction / base.width;
    const previewWidth = Number(img.getAttribute('width'));
    const target = strip.clientWidth * devicePixelRatio * (window.visualViewport?.scale || 1);
    const limit = Math.min(16383, 16383 / ratio, Math.sqrt(16_000_000 / ratio));
    const width = Math.min(Math.ceil(target), Math.floor(limit));
    // Never replace a sharp preview with a lower-resolution canvas.
    if (limit < previewWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(previewWidth, width);
    canvas.height = Math.max(1, Math.round(canvas.width * ratio));
    // Map the strip's exact PDF interval onto integer pixel boundaries, even on zoom.
    const viewport = page.getViewport({ scale: canvas.width / base.width });
    const sy = canvas.height / (viewport.height * fraction);
    const transform = [1, 0, 0, sy, 0, -top * viewport.height * sy];
    job.task = page.render({ canvas, viewport, transform });
    await job.task.promise;
    if (job.cancelled) return;
    const previous = strip.querySelector('canvas');
    if (previous) previous.replaceWith(canvas);
    else strip.append(canvas);
  }

  async function drawNext() {
    if (active) return;
    const strip = [...visible, ...near].find(s => !done.has(s));
    if (!strip) return;
    const job = active = { strip };
    const section = strip.parentElement;
    const number = pageNumbers.get(section);
    try {
      await drawStrip(job, number);
      if (job.cancelled) return;
      layers.show(number).catch(error => console.warn('Enlaces', error));
      if (!fillingText) {
        fillingText = true;
        layers.fillText();
      }
    } catch (error) {
      if (!job.cancelled) console.warn(`Página ${number}`, error);
    } finally {
      if (!job.cancelled) done.add(strip);
      active = null;
      drawNext();
    }
  }

  function cancel() {
    if (!active) return;
    active.cancelled = true;
    active.task?.cancel();
  }

  const observers = [];
  function observe(margin, update) {
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) update(entry.target, entry.isIntersecting);
      if (active && !near.has(active.strip) && !visible.has(active.strip)) cancel();
      drawNext();
    }, { rootMargin: `${margin}px 0px` });
    strips.forEach(strip => observer.observe(strip));
    observers.push(observer);
  }

  function refresh() {
    cancel();
    observers.splice(0).forEach(observer => observer.disconnect());
    visible.clear();
    near.clear();
    done.clear();
    layers.resize();
    observe(0, (s, inside) => inside ? visible.add(s) : visible.delete(s));
    observe(innerHeight, (s, inside) => inside ? near.add(s) : near.delete(s));
  }
  let timer;
  function resize() {
    clearTimeout(timer);
    timer = setTimeout(refresh, 150);
  }
  window.addEventListener('resize', resize);
  window.visualViewport?.addEventListener('resize', resize);
  refresh();
}

start(document.querySelector('main')).catch(error => console.warn('Vista previa', error));
