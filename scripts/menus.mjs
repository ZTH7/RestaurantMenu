import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const modes = ['fast', 'interactive'];
const reserved = ['index', '404', 'assets', ...modes];

async function entries(dir) {
  const stat = await lstat(dir);
  if (stat.isSymbolicLink()) throw new Error(`Symlink not allowed: ${dir}`);
  if (!stat.isDirectory()) throw new Error(`Invalid menu directory: ${dir}`);
  return (await readdir(dir)).filter(name => !name.startsWith('.'));
}

export async function discover(root) {
  const menus = new Map();
  for (const mode of await entries(root)) {
    if (!modes.includes(mode)) throw new Error(`Invalid menu mode: ${JSON.stringify(mode)}`);
    for (const slug of await entries(join(root, mode))) {
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || reserved.includes(slug)) {
        throw new Error(`Invalid or reserved menu name: ${JSON.stringify(slug)}`);
      }
      if (menus.has(slug)) throw new Error(`Duplicate menu: ${slug}`);
      const dir = join(root, mode, slug);
      const files = await entries(dir);
      const file = join(dir, 'menu.pdf');
      if (files.length !== 1 || files[0] !== 'menu.pdf' || !(await lstat(file)).isFile()) {
        throw new Error(`${dir}: expected only a regular menu.pdf`);
      }
      menus.set(slug, { mode, slug, file });
    }
  }
  return [...menus.keys()].sort().map(slug => menus.get(slug));
}
