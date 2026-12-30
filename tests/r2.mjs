/** wrangler.jsonc has no R2, because not every account does. This writes a copy that has it, for tests. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export function configWithR2() {
  const c = JSON.parse(readFileSync(join(root, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  delete c.$schema;
  c.main = join(root, c.main); c.assets.directory = join(root, c.assets.directory);
  for (const d of c.d1_databases) d.migrations_dir = join(root, d.migrations_dir);
  c.r2_buckets = [{ binding: 'FILES', bucket_name: 'flint-files' }];
  const file = join(root, 'tests/e2e/out/wrangler-r2.json');
  mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(c));
  return file;
}
