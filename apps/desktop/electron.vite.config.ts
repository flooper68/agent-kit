import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

const changelog = readFileSync(
  resolve(import.meta.dirname, '../../CHANGELOG.md'),
  'utf8'
);
const appVersion = (
  JSON.parse(
    readFileSync(resolve(import.meta.dirname, 'package.json'), 'utf8')
  ) as {
    version: string;
  }
).version;

// The page may load nothing from outside and talk only to Agent Kit services.
const policy = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  'media-src blob:',
  "font-src 'self' data:",
  "frame-src 'self' mcp-app:",
  'connect-src http://127.0.0.1:* ws://127.0.0.1:* https://*.ts.net:* wss://*.ts.net:*',
].join('; ');

export default defineConfig({
  main: { build: { externalizeDeps: false } },
  preload: {
    build: {
      externalizeDeps: false,
      rollupOptions: {
        // A sandboxed window only accepts CommonJS here.
        output: { format: 'cjs', entryFileNames: 'index.cjs' },
      },
    },
  },
  renderer: {
    define: {
      __CHANGELOG__: JSON.stringify(changelog),
      __APP_VERSION__: JSON.stringify(appVersion),
    },
    plugins: [
      react(),
      {
        name: 'content-security-policy',
        apply: 'build',
        transformIndexHtml: () => [
          {
            tag: 'meta',
            attrs: { 'http-equiv': 'Content-Security-Policy', content: policy },
            injectTo: 'head-prepend',
          },
        ],
      },
    ],
  },
});
