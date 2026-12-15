import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import { origin } from './src/navigation';

export default defineConfig({
  site: origin,
  base: '/docs',
  output: 'static',
  trailingSlash: 'always',
  integrations: [mdx()],
  build: { inlineStylesheets: 'never' },
  markdown: { syntaxHighlight: false },
  vite: { build: { assetsInlineLimit: 0 } },
});
