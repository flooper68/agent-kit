import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

// The page may load nothing from outside and talk only to Agent Kit services.
const policy = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  'media-src blob:',
  "font-src 'self' data:",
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
