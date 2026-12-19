import { createLayers } from './layers.mjs';

const asset = path => new URL(path, import.meta.url).href;

function release(section) {
  const canvas = section.querySelector('canvas');
  if (!canvas) return;
  canvas.remove();
  canvas.width = canvas.height = 0;
}

async function start(main) {
  const sections = [...main.children];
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

  const pdfjs = await import('./pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = asset('pdf.worker.min.mjs');
  const doc = await pdfjs.getDocument({
    url: main.dataset.pdf, cMapUrl: asset('cmaps/'), standardFontDataUrl: asset('standard_fonts/'),
    wasmUrl: asset('wasm/'), iccUrl: asset('iccs/')
  }).promise;

  // Only draw one page at a time. Completed previews remain underneath the canvas.
  const layers = createLayers(pdfjs, doc, sections);
  let fillingText = false;
  const near = new Set();
  const visible = new Set();
  const done = new Set();
  let active;
  async function drawNext() {
    if (active) return;
    const section = [...visible, ...near].find(s => !done.has(s));
    if (!section) return;
    const job = active = { section };
    const number = sections.indexOf(section) + 1;
    try {
      const page = await doc.getPage(number);
      if (job.cancelled) return;
      const base = page.getViewport({ scale: 1 });
      const target = section.clientWidth * devicePixelRatio * (window.visualViewport?.scale || 1);
      const scale = Math.min(target / base.width, Math.sqrt(4_000_000 / (base.width * base.height)));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      job.task = page.render({ canvas, viewport });
      await job.task.promise;
      if (job.cancelled) return;
      release(section);
      section.append(canvas);
      layers.show(number).catch(error => console.warn('Enlaces', error));
      if (!fillingText) {
        fillingText = true;
        layers.fillText();
      }
    } catch (error) {
      if (!job.cancelled) console.warn(`Página ${number}`, error);
    } finally {
      if (!job.cancelled) done.add(section);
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
      if (active && !near.has(active.section) && !visible.has(active.section)) cancel();
      drawNext();
    }, { rootMargin: `${margin}px 0px` });
    sections.forEach(section => observer.observe(section));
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
    observe(2 * innerHeight, (s, inside) => {
      if (inside) return;
      const img = s.querySelector('img');
      if (img.naturalWidth) {
        release(s);
        if (done.delete(s)) layers.leave(sections.indexOf(s) + 1);
      }
    });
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
