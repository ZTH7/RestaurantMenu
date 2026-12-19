async function destination(doc, { url, dest }) {
  if (url && /^(https?:|mailto:|tel:)/i.test(url)) return url;
  if (typeof dest === 'string') dest = await doc.getDestination(dest);
  if (!Array.isArray(dest)) return;
  const ref = dest[0];
  const index = Number.isInteger(ref) ? ref : await doc.getPageIndex(ref);
  if (index >= 0 && index < doc.numPages) return `#page-${index + 1}`;
}

async function addLinks(doc, page, container) {
  const view = page.getViewport({ scale: 1 });
  const visibility = await doc.getOptionalContentConfig({ intent: 'display' });
  for (const item of await page.getAnnotations({ intent: 'display' })) {
    // PDF annotation flags: Invisible, Hidden and NoView.
    if (item.subtype !== 'Link' || (item.annotationFlags & (1 | 2 | 32))) continue;
    if (item.oc && !visibility.isVisible(item.oc)) continue;
    const href = await destination(doc, item).catch(() => null);
    if (!href) continue;
    const link = document.createElement('a');
    link.href = href;
    link.ariaLabel = href.startsWith('#page-') ? `Página ${href.slice(6)}` : href;
    if (/^https?:/i.test(href)) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
    // Normalized viewport coordinates track layout width without a resize handler.
    const [x1, y1, x2, y2] = item.rect;
    const [a, b] = view.convertToViewportPoint(x1, y1);
    const [c, d] = view.convertToViewportPoint(x2, y2);
    Object.assign(link.style, {
      left: `${100 * Math.min(a, c) / view.width}%`, top: `${100 * Math.min(b, d) / view.height}%`,
      width: `${100 * Math.abs(c - a) / view.width}%`, height: `${100 * Math.abs(d - b) / view.height}%`
    });
    container.append(link);
  }
}

export function createLayers(pdfjs, doc, sections) {
  const text = new Map();
  function ensureText(n) {
    if (text.has(n)) return text.get(n);
    const ready = doc.getPage(n).then(async page => {
      const section = sections[n - 1];
      const container = document.createElement('div');
      container.className = 'textLayer';
      section.append(container);
      const base = page.getViewport({ scale: 1 });
      function viewport() {
        const scale = section.clientWidth / base.width;
        container.style.setProperty('--total-scale-factor', scale * base.userUnit);
        return base.clone({ scale });
      }
      const layer = new pdfjs.TextLayer({
        textContentSource: page.streamTextContent(), container, viewport: viewport()
      });
      await layer.render();
      return () => layer.update({ viewport: viewport() });
    }).catch(error => console.warn(`Texto ${n}`, error));
    text.set(n, ready);
    return ready;
  }

  return {
    async show(n) {
      ensureText(n);
      const section = sections[n - 1];
      if (section.querySelector('.links')) return;
      const links = document.createElement('div');
      links.className = 'links';
      section.append(links);
      await addLinks(doc, await doc.getPage(n), links);
    },
    async fillText() {
      for (let n = 1; n <= sections.length; n++) {
        await new Promise(resolve => setTimeout(resolve, 0));
        await ensureText(n);
      }
    },
    resize() {
      for (const ready of text.values()) ready.then(update => update?.());
    }
  };
}
