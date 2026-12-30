/** Makes the plugin folder that Obsidian loads: node obsidian-plugin/build.mjs */
import { copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const out = process.argv[2] ? `${process.argv[2]}/` : here('./dist/flint-sync/');
mkdirSync(out, { recursive: true });
await build({
  entryPoints: [here('./src/main.ts')], outfile: `${out}main.js`, bundle: true, format: 'cjs', platform: 'browser', target: 'es2022',
  external: ['obsidian'], minify: true, legalComments: 'inline', logLevel: 'warning',
  tsconfigRaw: { compilerOptions: {} },
  alias: { '@shared': here('../shared') },
  // Only tests may use another key than the real one to check releases with.
  define: { 'import.meta.env.VITE_RELEASE_KEY': JSON.stringify(process.env.VITE_RELEASE_KEY ?? ''), 'import.meta.env.VITE_APP_VERSION': '""' },
  plugins: [{ name: 'stand-ins', setup: (b) => {
    b.onResolve({ filter: /^\.\/kdf$/ }, () => ({ path: here('./src/kdf.ts') }));
    b.onResolve({ filter: /^\.\/(api|native)$/ }, () => ({ path: here('./src/flintHost.ts') }));
  } }],
});
copyFileSync(here('./manifest.json'), `${out}manifest.json`);
console.log(`Built in ${out}`);
