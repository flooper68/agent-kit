// Bundle the existing Agent Kit site alone. Never ship the legacy Clerk/Vite dashboard.
import { build } from '../../apps/web/node_modules/vite/dist/node/index.js';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, copyFileSync } from 'node:fs';
const root = fileURLToPath(new URL('../../apps/web/', import.meta.url));
const outDir = fileURLToPath(new URL('../apps/web/public/', import.meta.url));
process.chdir(root);
await build({
  root,
  envFile: false,
  publicDir: false,
  define: { 'import.meta.env.VITE_PLATFORM': '"cloudflare"' },
  plugins: [
    {
      name: 'agent-kit-public',
      enforce: 'pre',
      transformIndexHtml: {
        order: 'pre',
        handler(html) {
          return html.replace('/src/main.tsx', '/src/public-site.tsx');
        },
      },
    },
  ],
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: { input: resolve(root, 'index.html') },
  },
});
copyFileSync(
  resolve(root, 'public/favicon.svg'),
  resolve(outDir, 'favicon.svg')
);
for (const font of ['Geist', 'GeistMono']) {
  copyFileSync(
    resolve(root, '../../packages/ui/src/fonts/' + font + '-Variable.woff2'),
    resolve(outDir, font + '.woff2')
  );
}
writeFileSync(
  resolve(outDir, '_headers'),
  `/*
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: same-origin
  Content-Security-Policy: default-src 'self'; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'
/console-ui/*
  Cache-Control: public, max-age=0, must-revalidate
/assets/*
  Cache-Control: public, max-age=31536000, immutable
/
  Cache-Control: public, max-age=0, must-revalidate, no-transform
`
);

// A separate entry keeps the private thread workspace off the
// public page. No page data is included in this shared, static client bundle.
await build({
  root,
  envFile: false,
  publicDir: false,
  base: '/console-ui/',
  build: {
    outDir: resolve(outDir, 'console-ui'),
    emptyOutDir: true,
    cssCodeSplit: false,
    rollupOptions: {
      input: resolve(root, 'src/console/index.tsx'),
      output: {
        entryFileNames: 'console.js',
        manualChunks(id) {
          if (id.includes('/react-markdown/') || id.includes('/remark-gfm/'))
            return 'markdown';
        },
        assetFileNames: (asset) =>
          asset.names?.some((name) => name.endsWith('.css'))
            ? 'console.css'
            : '[name]-[hash][extname]',
      },
    },
  },
});

// Serve the same Lucide artwork for server-rendered, non-React content.
const { createRequire } = await import('node:module');
const fromWeb = createRequire(resolve(root, 'package.json'));
const icons = fromWeb('lucide-react');
const { createElement } = fromWeb('react');
const { renderToStaticMarkup } = fromWeb('react-dom/server');
const selectedIcons = [
  'RefreshCw',
  'ArrowUpRight',
  'ArrowRight',
  'Plus',
  'GitBranch',
  'ShieldCheck',
  'Pause',
  'CircleCheck',
  'CircleAlert',
  'MessagesSquare',
  'Activity',
  'Cpu',
  'Laptop',
  'Cloud',
  'Server',
  'Bot',
  'Box',
  'Terminal',
  'Clock',
  'Workflow',
  'Layers',
  'KeyRound',
  'FlaskConical',
  'Monitor',
  'Search',
  'ArrowLeft',
  'Check',
  'ChevronRight',
  'ChevronsUpDown',
  'Inbox',
  'Play',
  'Globe',
  'ArrowUp',
  'ArrowDownToLine',
  'CalendarClock',
  'FileText',
  'Headphones',
  'Clapperboard',
  'Network',
  'Send',
  'FolderKanban',
  'CodeXml',
  'ScrollText',
  'Users',
  'Unplug',
  'Boxes',
  'ArrowUpDown',
  'Radio',
  'ChartNoAxesColumn',
  'Settings2',
];
const symbols = selectedIcons.map((name) => {
  if (!icons[name]) throw Error('Missing Lucide asset: ' + name);
  const svg = renderToStaticMarkup(createElement(icons[name]));
  return (
    '<symbol id="' +
    name +
    '" viewBox="0 0 24 24">' +
    svg.slice(svg.indexOf('>') + 1, svg.lastIndexOf('</svg>')) +
    '</symbol>'
  );
});
writeFileSync(
  resolve(outDir, 'console-ui/icons.svg'),
  '<svg xmlns="http://www.w3.org/2000/svg">' + symbols.join('') + '</svg>'
);
