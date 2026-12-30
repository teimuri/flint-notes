/**
 * Puts together the repository of the Obsidian plugin in flint-sync/, with everything needed to build it: node scripts/plugin-repo.mjs
 * It only writes files. Committing and publishing are separate steps.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { root } from './cloudflare.mjs';

const out = join(root, 'flint-sync');
const from = (path) => join(root, path);
const put = (path, text) => { mkdirSync(dirname(join(out, path)), { recursive: true }); writeFileSync(join(out, path), text); };
const json = (path) => JSON.parse(readFileSync(from(path), 'utf8'));
const own = json('package.json');
const installed = (name) => json(`node_modules/${name}/package.json`).version;

mkdirSync(out, { recursive: true });
for (const dir of ['plugin', 'src', 'shared']) rmSync(join(out, dir), { recursive: true, force: true });
cpSync(from('obsidian-plugin/src'), join(out, 'plugin/src'), { recursive: true });
for (const file of ['shared/api.ts', 'shared/limits.ts', 'shared/release.ts', 'src/lib/bytes.ts', 'src/lib/cloudflare.ts', 'src/lib/crypto.ts', 'src/lib/kdf.worker.ts', 'src/lib/release.ts']) put(file, readFileSync(from(file)));
put('src/lib/api.ts', "export { api } from '../../plugin/src/flintHost';\n");
put('src/lib/native.ts', "export * from '../../plugin/src/flintHost';\n");
put('src/lib/kdf.ts', "export { argon2 } from '../../plugin/src/kdf';\n");
put('src/env.d.ts', 'interface ImportMeta { readonly env: Record<string, string> }\n');

const manifest = json('obsidian-plugin/manifest.json');
put('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
const versions = existsSync(join(out, 'versions.json')) ? JSON.parse(readFileSync(join(out, 'versions.json'), 'utf8')) : {};
put('versions.json', `${JSON.stringify({ ...versions, [manifest.version]: manifest.minAppVersion }, null, 2)}\n`);
for (const file of ['README.md', 'esbuild.config.mjs']) put(file, readFileSync(from(`obsidian-plugin/repo/${file}`)));
put('LICENSE', readFileSync(from('obsidian-plugin/repo/LICENSE')));
put('THIRD-PARTY.md', ['fflate', 'hash-wasm'].map((name) => {
  const file = readdirSync(from(`node_modules/${name}`)).find((f) => /^licen[sc]e/i.test(f));
  return `## ${name} ${installed(name)}\n\n${readFileSync(from(`node_modules/${name}/${file}`), 'utf8').trim()}\n`;
}).join('\n'));
put('package.json', `${JSON.stringify({
  name: manifest.id, version: manifest.version, private: true, type: 'module', description: manifest.description, license: 'MIT', repository: 'github:teimuri/flint-sync',
  scripts: { build: 'tsc --noEmit && node esbuild.config.mjs' },
  devDependencies: Object.fromEntries(['esbuild', 'fflate', 'hash-wasm', 'typescript'].map((name) => [name, own.dependencies[name] ?? own.devDependencies[name] ?? `^${installed(name)}`])),
}, null, 2)}\n`);
put('tsconfig.json', `${JSON.stringify({ compilerOptions: { target: 'ES2023', lib: ['ES2024', 'DOM', 'DOM.Iterable'], module: 'ESNext', moduleResolution: 'Bundler', strict: true, noUnusedLocals: true, noFallthroughCasesInSwitch: true, skipLibCheck: true, isolatedModules: true, noEmit: true, types: [], paths: { '@shared/*': ['./shared/*'] } }, include: ['plugin', 'src', 'shared'] }, null, 2)}\n`);
put('.gitignore', 'node_modules/\nmain.js\n.DS_Store\n');
console.log(`Flint Sync ${manifest.version} is ready in flint-sync/`);
