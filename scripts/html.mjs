const head = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">`;

export function menuHtml({ slug, mode, pages, pdfUrl }, runtimeUrl) {
  const interactive = mode === 'interactive';
  const eagerCount = pages[0].width > pages[0].height ? 2 : 1;
  const images = pages.map(({ src, width, height }, i) => {
    const loading = i < eagerCount ? 'eager' : 'lazy';
    const priority = i === 0 ? ' fetchpriority="high"' : ' decoding="async"';
    return `<section id="page-${i + 1}" style="aspect-ratio:${width}/${height}">
<img src="${src}" width="${width}" height="${height}" loading="${loading}"${priority} alt="Página ${i + 1} de la carta. Si no se carga, recarga la página.">
</section>`;
  });
  return `${head}
<title>Carta · ${slug}</title>
<style>
body{margin:0;background:#fff;color:#242424;font:1rem/1.5 system-ui,sans-serif}
section{position:relative}
img{display:block;width:100%;height:auto}
</style>
${interactive && runtimeUrl ? `<link rel="stylesheet" href="${runtimeUrl}viewer.css">` : ''}
</head>
<body>
<main${interactive ? ` data-pdf="${pdfUrl}"` : ''}>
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
