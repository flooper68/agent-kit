import { useEffect, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { Maximize2, X } from 'lucide-react';
import type { AgentKind, Item } from '@agent-kit/protocol';
import { Dialog as Base, useTheme } from '@agent-kit/ui';
import { IconButton, Spin } from './ui.tsx';
import { agentName } from './words.ts';

// A picture that an agent drew: HTML with SVG and CSS, shown still. It comes
// from an agent, which repeats what it read, so it is kept apart like a page
// from a stranger: no code runs in it, and it reaches no address.

/** Its own policy: it may load nothing at all. */
export const POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";

/**
 * The frame may be read from outside, so that the app can measure it, colour
 * it and take its clicks. That is safe only while no script runs in it:
 * NEVER add `allow-scripts` beside `allow-same-origin`.
 */
export const SANDBOX = 'allow-same-origin';

/** Most of what an agent should draw is no higher. */
const HIGHEST = 480;

/** The colours of the app, as an agent writes them: `var(--foreground)`. */
const COLOURS = [
  'background',
  'foreground',
  'card',
  'muted',
  'muted-foreground',
  'border',
  'primary',
  'primary-foreground',
  'accent',
  'destructive',
  'info',
];

/** Without what could run, load or look a name up. */
export function clean(html: string) {
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true, svg: true, svgFilters: true },
    FORBID_TAGS: [
      'link',
      'meta',
      'base',
      'script',
      'iframe',
      'frame',
      'object',
      'embed',
      'form',
      'portal',
    ],
    FORBID_ATTR: ['srcset', 'ping', 'formaction', 'action'],
    // A style sheet at the very start would be lost otherwise.
    FORCE_BODY: true,
  });
}

export function pageOf(html: string) {
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${POLICY}"><style>html{color-scheme:light dark}body{margin:0;padding:16px;font:13px/1.45 system-ui,-apple-system,sans-serif;color:var(--foreground);background:transparent;overflow-wrap:anywhere}svg,img{max-width:100%}a{color:var(--info)}</style></head><body>${clean(html)}</body></html>`;
}

/** The frame, coloured like the app, as high as it is up to `highest`. */
function Frame({
  html,
  title,
  highest,
}: {
  html: string;
  title: string;
  highest?: number;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(0);
  const { resolvedTheme } = useTheme();
  const [page] = useState(() => pageOf(html));

  const paint = () => {
    const doc = frame.current?.contentDocument;
    if (!doc?.documentElement) return;
    const from = getComputedStyle(frame.current!);
    for (const name of COLOURS) {
      const value = from.getPropertyValue(`--${name}`).trim();
      if (value)
        doc.documentElement.style.setProperty(`--${name}`, `hsl(${value})`);
    }
    doc.documentElement.style.colorScheme =
      resolvedTheme === 'dark' ? 'dark' : 'light';
  };
  // When the theme changes, without loading it again.
  useEffect(paint, [resolvedTheme]);

  const onLoad = () => {
    const doc = frame.current?.contentDocument;
    if (!doc?.body) return;
    paint();
    const measure = () => setHeight(doc.documentElement.scrollHeight);
    measure();
    new ResizeObserver(measure).observe(doc.body);
    // The app takes every click: a link to the web opens in the browser.
    doc.addEventListener('click', (e) => {
      const link = (e.target as Element | null)?.closest?.('a');
      e.preventDefault();
      const href = link?.getAttribute('href') ?? '';
      if (/^https?:\/\//i.test(href)) window.open(href, '_blank');
    });
    doc.addEventListener('submit', (e) => e.preventDefault());
  };

  return (
    <iframe
      ref={frame}
      title={title}
      sandbox={SANDBOX}
      srcDoc={page}
      onLoad={onLoad}
      className="block w-full border-0"
      style={{
        height: highest ? Math.min(height, highest) : height,
        colorScheme: 'normal',
      }}
    />
  );
}

/** A visual in the chat, or "Drawing…" while the agent still writes it. */
export function Visual({
  item,
  agent,
  waiting,
}: {
  item: Item;
  agent: AgentKind;
  /** While it came short and is asked for whole. */
  waiting: 'coming' | 'failed' | null;
}) {
  const [large, setLarge] = useState(false);
  const content = item.content.kind === 'tool' ? item.content : null;
  if (!content) return null;
  const title = String(content.input.title ?? 'A picture');
  const html = String(content.input.html ?? '');
  if (item.state === 'open')
    return (
      <div className="visual flex items-center gap-2 px-3 py-2" role="status">
        <Spin />
        <span className="truncate font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">Drawing…</span>
      </div>
    );
  return (
    <figure className="visual" aria-label={title}>
      <figcaption className="flex items-center gap-2 border-b px-3 py-2">
        <span className="truncate font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">
          Shown by {agentName(agent)}
        </span>
        <span className="flex-1" />
        <IconButton
          icon={Maximize2}
          label="Show large"
          onClick={() => setLarge(true)}
        />
      </figcaption>
      {waiting ? (
        <div className="flex h-24 items-center justify-center">
          {waiting === 'failed' ? (
            <span className="text-xs text-muted-foreground">
              It could not be loaded.
            </span>
          ) : (
            <Spin />
          )}
        </div>
      ) : (
        <Frame key={html} html={html} title={title} highest={HIGHEST} />
      )}
      {large && !waiting && (
        <Base open onOpenChange={(open) => !open && setLarge(false)}>
          <Base.Content
            position="left"
            size="full"
            showOverlay={false}
            className="visual-large border-0 bg-[rgb(10_10_10/0.88)] p-0"
          >
            <header className="dark drag flex items-center gap-2 px-4 py-2 text-foreground">
              <Base.Title className="min-w-0 truncate text-[13px] font-medium leading-[18px]">
                {title}
              </Base.Title>
              <span className="flex-1" />
              <IconButton
                icon={X}
                label="Close"
                keys="Esc"
                onClick={() => setLarge(false)}
              />
            </header>
            <div
              className="flex flex-1 items-center justify-center overflow-auto p-8"
              onClick={() => setLarge(false)}
            >
              <div
                className="w-full max-w-[960px] overflow-hidden rounded-xl bg-background"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="p-3">
                  <Frame html={html} title={title} />
                </div>
              </div>
            </div>
          </Base.Content>
        </Base>
      )}
    </figure>
  );
}
