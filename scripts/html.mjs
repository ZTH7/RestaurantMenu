const head = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">`;

export function menuHtml({ slug, mode, pages, pdfUrl, pdfSize, chunkSize }, runtimeUrl) {
  const interactive = mode === 'interactive';
  const chunks = chunkSize ? ` data-size="${pdfSize}" data-chunk-size="${chunkSize}"` : '';
  const eagerCount = pages[0].width > pages[0].height ? 2 : 1;
  const images = pages.map(({ strips, width, height, previewOnly }, i) => {
    const tiles = strips.map(({ src, offsetY, height: h }, j) => {
      const loading = i < eagerCount && !j ? 'eager' : 'lazy';
      const priority = !i && !j ? ' fetchpriority="high"' : ' decoding="async"';
      return `<div class="strip" data-y="${offsetY}" style="aspect-ratio:${width}/${h}">
<img src="${src}" width="${width}" height="${h}" loading="${loading}"${priority} alt="Página ${i + 1} de la carta. Si no se carga, recarga la página.">
</div>`;
    });
    const flag = interactive && previewOnly ? ' data-preview-only' : '';
    return `<section id="page-${i + 1}" data-height="${height}"${flag}>${tiles.join('\n')}</section>`;
  });
  return `${head}
<title>Carta · ${slug}</title>
<style>
body{margin:0;background:#fff;color:#242424;font:1rem/1.5 system-ui,sans-serif}
section,.strip{position:relative}
img{display:block;width:100%;height:auto}
</style>
${interactive && runtimeUrl ? `<link rel="stylesheet" href="${runtimeUrl}viewer.css">` : ''}
</head>
<body>
<main${interactive ? ` data-pdf="${pdfUrl}"${chunks}` : ''}>
${images.join('\n')}
</main>
${interactive && runtimeUrl ? `<script type="module" src="${runtimeUrl}viewer.mjs"></script>` : ''}
</body>
</html>`;
}

export function notFoundHtml() {
  return `${head}
<title>Carta no disponible</title>
<style>
body{margin:0;min-height:100svh;display:grid;place-items:center;background:#fff;color:#242424;font:1.1rem/1.5 system-ui,sans-serif}
main{max-width:28ch;padding:1.5rem;text-align:center}
strong{display:block;font:600 1.8rem/1.2 Georgia,serif;margin-bottom:.6rem}
</style>
</head>
<body><main><strong>Carta no disponible.</strong> Comprueba el enlace o pide ayuda al personal.</main></body>
</html>`;
}
