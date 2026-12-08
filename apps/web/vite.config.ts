import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

// The CSP only allows our own origin, so runtime data from packages is served from it: the emoji
// picker's Emojibase data (and the GitHub shortcodes the composer suggests) and the MediaPipe files
// camera backgrounds load. Served in dev and copied into the build.
const resolve = createRequire(import.meta.url).resolve;
const selfHostedFiles = [
  { prefix: '/emojibase/en', dir: join(dirname(resolve('emojibase-data/package.json')), 'en'), files: ['data.json', 'messages.json', 'shortcodes/github.json'] },
  {
    prefix: '/mediapipe/wasm',
    // The package exports only its bundles, so its folder is found from the main one.
    dir: join(dirname(resolve('@mediapipe/tasks-vision')), 'wasm'),
    files: ['vision_wasm_internal.js', 'vision_wasm_internal.wasm', 'vision_wasm_nosimd_internal.js', 'vision_wasm_nosimd_internal.wasm'],
  },
];
const contentTypes: Record<string, string> = { json: 'application/json', js: 'text/javascript', wasm: 'application/wasm' };

function selfHostedPackageFiles(): Plugin {
  return {
    name: 'sisoda-self-hosted',
    configureServer(server) {
      for (const { prefix, dir, files } of selfHostedFiles) {
        server.middlewares.use(prefix, (req, res, next) => {
          const file = files.find((name) => req.url === `/${name}`);
          if (!file) return next();
          res.setHeader('content-type', contentTypes[file.split('.').pop()!]!);
          res.end(readFileSync(join(dir, file)));
        });
      }
    },
    generateBundle() {
      for (const { prefix, dir, files } of selfHostedFiles) {
        for (const file of files) {
          this.emitFile({ type: 'asset', fileName: `${prefix.slice(1)}/${file}`, source: readFileSync(join(dir, file)) });
        }
      }
    },
  };
}

// Hashed scripts, styles and WebAssembly are brotli-compressed at the highest level once at build time;
// Caddy serves the .br file (file_server precompressed) instead of compressing on every request.
function precompressAssets(): Plugin {
  return {
    name: 'sisoda-precompress',
    apply: 'build',
    writeBundle(options, bundle) {
      for (const fileName of Object.keys(bundle)) {
        if (!/^assets\/.+\.(js|css|wasm)$/.test(fileName)) continue;
        const path = join(options.dir!, fileName);
        const compressed = brotliCompressSync(readFileSync(path), { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } });
        writeFileSync(`${path}.br`, compressed);
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), selfHostedPackageFiles(), precompressAssets()],
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
      '/archive': 'http://localhost:3000',
      '/socket.io': { target: 'http://localhost:3000', ws: true },
      '/livekit': { target: 'http://localhost:7880', ws: true, rewrite: (path) => path.replace(/^\/livekit/, '') },
    },
  },
});
