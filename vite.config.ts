import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { type Plugin, defineConfig } from 'vite';

/** Writes the service worker (with the list of files to keep offline) and the security headers. The apps use the same files and rules. */
function appShell(): Plugin {
  return {
    name: 'app-shell',
    apply: 'build',
    generateBundle(_options, bundle) {
      const csp = [
        "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' blob: data: https:", "media-src blob:",
        "font-src 'self' data:", "connect-src 'self' blob:", "manifest-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
      ].join('; ');

      // Start with the entry and everything it imports directly. Heavy extras are cached when first used.
      const shell = new Set<string>();
      const add = (name: string) => {
        const file = bundle[name];
        if (!file || shell.has(`/${name}`)) return;
        shell.add(`/${name}`);
        if (file.type === 'chunk') {
          file.imports.forEach(add);
          for (const css of (file as { viteMetadata?: { importedCss: Set<string> } }).viteMetadata?.importedCss ?? []) add(css);
        }
      };
      for (const file of Object.values(bundle)) if (file.type === 'chunk' && file.isEntry) add(file.fileName);
      for (const name of Object.keys(bundle)) if (/kdf\.worker.*\.js$/.test(name)) shell.add(`/${name}`);
      const files = ['/', '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png', ...[...shell].sort()];
      const version = createHash('sha256').update(files.join()).update(readFileSync('src/sw.js')).digest('hex').slice(0, 12);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: readFileSync('src/sw.js', 'utf8').replace('__VERSION__', version).replace("'__FILES__'", JSON.stringify(files)) });

      this.emitFile({
        type: 'asset', fileName: '_headers',
        source: `/*\n  Content-Security-Policy: ${csp}\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  Cross-Origin-Opener-Policy: same-origin\n  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()\n  Strict-Transport-Security: max-age=31536000\n\n/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n\n/sw.js\n  Cache-Control: no-cache\n`,
      });
    },
  };
}

/** Writes licenses.txt: the notices of every library that is really in the build. Their licences ask for this. Settings > About shows it. */
const used = new Set<string>();
const collect = (): Plugin => ({
  name: 'collect-libraries',
  generateBundle(_options, bundle) {
    for (const file of Object.values(bundle)) for (const id of file.type === 'chunk' ? Object.keys(file.modules) : file.originalFileNames) if (id.includes('node_modules')) used.add(id.split('?')[0]!.replace(/^\0/, ''));
  },
});
function licences(): Plugin {
  return {
    name: 'licences', apply: 'build', enforce: 'post',
    generateBundle() {
      const found = new Map<string, string>();
      for (const id of used) {
        let dir = dirname(id);
        while (!(existsSync(join(dir, 'package.json')) && (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: string; version?: string }).version)) dir = dirname(dir);
        const { name, version, license } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name: string; version: string; license?: string };
        if (found.has(name)) continue;
        const files = readdirSync(dir).filter((f) => /^(licen[sc]e|copying|notice)/i.test(f) && !/\.(js|ts)$/.test(f));
        if (!files.length) this.error(`${name} has no licence file. Add its notice before publishing.`);
        found.set(name, `${name} ${version}${license ? ` (${license})` : ''}\n\n${files.map((f) => readFileSync(join(dir, f), 'utf8').trim()).join('\n\n')}`);
      }
      const rule = `\n\n${'-'.repeat(72)}\n\n`;
      this.emitFile({ type: 'asset', fileName: 'licenses.txt', source: `Flint includes these open-source libraries. Thank you to the people who make them.${rule}${[...found.keys()].sort().map((n) => found.get(n)).join(rule)}\n` });
    },
  };
}

export default defineConfig({
  plugins: [react(), collect(), appShell(), licences()],
  define: { 'import.meta.env.VITE_APP_VERSION': JSON.stringify(JSON.parse(readFileSync('package.json', 'utf8')).version) },
  resolve: {
    alias: { '@shared': fileURLToPath(new URL('./shared', import.meta.url)), '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  worker: { format: 'es', plugins: () => [collect()] },
  build: { outDir: 'dist', target: 'es2023', chunkSizeWarningLimit: 1500, reportCompressedSize: false },
  server: { port: 5173, strictPort: true, proxy: { '/api': { target: 'http://127.0.0.1:8787', ws: true } } },
});
