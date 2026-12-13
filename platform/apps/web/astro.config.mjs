import cloudflare from '@astrojs/cloudflare';
import { defineConfig, sessionDrivers } from 'astro/config';
export default defineConfig({
  output: 'server',
  site: 'https://agent-kit.flooper.me',
  devToolbar: { enabled: false },
  adapter: cloudflare({ imageService: 'passthrough' }),
  session: { driver: sessionDrivers.lruCache() },
  vite: { build: { assetsInlineLimit: 0 } },
});
