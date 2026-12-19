import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sandbox, put } from './fixtures.mjs';
import { discover } from '../scripts/menus.mjs';

test('slugs are sorted, unique across modes, and independent of hidden placeholders', async t => {
  const { root } = await sandbox(t);
  assert.deepEqual(await discover(root), []);
  const z = await put(root, 'fast', 'zeta');
  const a = await put(root, 'interactive', 'casa-2');
  assert.deepEqual(await discover(root), [
    { slug: 'casa-2', mode: 'interactive', file: a }, { slug: 'zeta', mode: 'fast', file: z }
  ]);
  await put(root, 'fast', 'casa-2');
  await assert.rejects(discover(root), /casa-2/);
});

for (const slug of ['404', 'index', 'assets', 'interactive', 'fast', 'A', 'a--b']) {
  test(`rejects invalid slug ${slug}`, async t => {
    const { root } = await sandbox(t);
    await put(root, 'fast', slug);
    await assert.rejects(discover(root), /invalid|reserved/i);
  });
}

test('does not publish missing, misnamed or ambiguous documents', async t => {
  const { root } = await sandbox(t);
  const dir = join(root, 'fast', 'casa');
  await mkdir(dir);
  await assert.rejects(discover(root), /menu\.pdf/);
  await writeFile(join(dir, 'other.pdf'), '');
  await assert.rejects(discover(root), /menu\.pdf/);
  await put(root, 'fast', 'casa');
  await assert.rejects(discover(root), /menu\.pdf/);
});

test('rejects linked folders outside menus', async t => {
  const { root, out } = await sandbox(t);
  await mkdir(out);
  await symlink(out, join(root, 'fast', 'linked'), 'junction');
  await assert.rejects(discover(root), /symlink/i);
});
