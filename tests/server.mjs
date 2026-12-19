import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { once } from 'node:events';

const types = { '.html': 'text/html', '.webp': 'image/webp', '.pdf': 'application/pdf',
  '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };

export async function serve(out) {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const file = extname(path) ? path : `${path}.html`;
    try {
      const body = await readFile(join(out, file));
      res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise(resolve => server.close(resolve))
  };
}
