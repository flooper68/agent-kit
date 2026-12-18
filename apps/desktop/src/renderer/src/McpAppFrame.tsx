import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Blocks,
  ExternalLink,
  EyeOff,
  Maximize2,
  RotateCw,
  X,
} from 'lucide-react';
import type {
  Item,
  McpAppCsp,
  McpAppResource,
  McpAppToolInfo,
  McpAppToolResult,
} from '@agent-kit/protocol';
import { Dialog as Base, useTheme } from '@agent-kit/ui';
import type { Client } from './client.ts';
import { setMcpAppHidden } from './mcpAppPrefs.ts';
import { IconButton, Spin } from './ui.tsx';

/**
 * Interactive MCP Apps run third-party scripts, so the iframe MUST NEVER get
 * `allow-same-origin` — keeping an opaque `null` origin prevents any access to
 * the host DOM, tokens, cookies, localStorage, or `window.desktop`.
 */
export const MCP_APP_SANDBOX = 'allow-scripts allow-forms';

const MIN_HEIGHT = 64;
const DEFAULT_HEIGHT = 180;
const MAX_INLINE_HEIGHT = 640;
const PROTOCOL_VERSION = '2026-01-26';

const THEME_VARS = [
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

const cleanHttpsOrigin = (value: string): string | null => {
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password)
      return null;
    return parsed.origin;
  } catch {
    return null;
  }
};

const joinOrigins = (domains?: string[]) =>
  (domains ?? [])
    .slice(0, 24)
    .map(cleanHttpsOrigin)
    .filter((v): v is string => Boolean(v))
    .join(' ');

/** Builds a strict Content-Security-Policy for an untrusted MCP App iframe. */
export function buildMcpAppCsp(csp?: McpAppCsp): string {
  const resources = joinOrigins(csp?.resourceDomains);
  const connect = joinOrigins(csp?.connectDomains);
  const frames = joinOrigins(csp?.frameDomains);
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline'${resources ? ` ${resources}` : ''}`,
    `style-src 'unsafe-inline'${resources ? ` ${resources}` : ''}`,
    `img-src data: blob:${resources ? ` ${resources}` : ''}`,
    `font-src data:${resources ? ` ${resources}` : ''}`,
    `connect-src ${connect || "'none'"}`,
    `frame-src ${frames || "'none'"}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

const escapeAttr = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

const readThemeVars = (el: HTMLElement | null): Record<string, string> => {
  const source = el ?? document.documentElement;
  const computed = getComputedStyle(source);
  const vars: Record<string, string> = {};
  for (const name of THEME_VARS) {
    const raw = computed.getPropertyValue(`--${name}`).trim();
    if (raw) vars[`--${name}`] = `hsl(${raw})`;
  }
  return vars;
};

/** Wraps an MCP App HTML resource with a strict CSP meta tag and theme CSS variables. */
export function buildMcpAppDocument(
  html: string,
  csp: McpAppCsp | undefined,
  themeVars: Record<string, string>,
  theme: 'light' | 'dark'
): string {
  const cspTag = `<meta http-equiv="Content-Security-Policy" content="${escapeAttr(buildMcpAppCsp(csp))}">`;
  const varDecls = Object.entries(themeVars)
    .map(([k, v]) => `${k}:${v}`)
    .join(';');
  const styleTag = `<style>:root{color-scheme:${theme};${varDecls}}</style>`;
  const injected = `${cspTag}${styleTag}`;
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (match) => `${match}${injected}`);
  }
  if (/<html\b[^>]*>/i.test(html)) {
    return html.replace(
      /<html\b[^>]*>/i,
      (match) => `${match}<head>${injected}</head>`
    );
  }
  return `<!doctype html><html><head>${injected}</head><body>${html}</body></html>`;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function SandboxFrame({
  client,
  item,
  resource,
  expanded,
  title,
}: {
  client: Client;
  item: Item & { content: Extract<Item['content'], { kind: 'tool' }> };
  resource: McpAppResource;
  expanded: boolean;
  title: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const { resolvedTheme } = useTheme();
  const theme = resolvedTheme === 'dark' ? 'dark' : 'light';
  const [height, setHeight] = useState(DEFAULT_HEIGHT);
  const initializedRef = useRef(false);

  const initialThemeVars = useMemo(
    () => readThemeVars(containerRef.current),
    // Snapshot once when resource HTML loads; subsequent changes go over postMessage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [resource.html]
  );

  const documentHtml = useMemo(
    () =>
      buildMcpAppDocument(resource.html, resource.csp, initialThemeVars, theme),
    // Keep iframe from reloading when theme toggles; theme updates travel via postMessage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [resource.html, resource.csp, initialThemeVars]
  );

  // Register the HTML under the isolated `mcp-app://` protocol so Chromium applies
  // the widget's own CSP header instead of inheriting the host window's `default-src 'self'`.
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const [pendingLink, setPendingLink] = useState<string | null>(null);
  useEffect(() => {
    initializedRef.current = false;
    const register = globalThis.window?.desktop?.registerMcpApp;
    if (!register) return;
    let active = true;
    let registeredId: string | null = null;
    setFrameUrl(null);
    setRegisterError(null);
    void register(documentHtml, resource.csp).then(
      ({ id, url }) => {
        if (!active) {
          globalThis.window?.desktop?.releaseMcpApp?.(id);
          return;
        }
        registeredId = id;
        setFrameUrl(url);
      },
      (err) => {
        if (!active) return;
        setRegisterError(
          (err as Error).message || 'Could not prepare sandboxed MCP app.'
        );
      }
    );
    return () => {
      active = false;
      if (registeredId)
        globalThis.window?.desktop?.releaseMcpApp?.(registeredId);
    };
  }, [documentHtml, resource.csp]);

  const postToFrame = useCallback((payload: unknown) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    // Opaque sandboxed iframe (`null` origin) requires '*' targetOrigin; we only
    // target our own iframe's contentWindow reference.
    win.postMessage(payload, '*');
  }, []);

  const sendToolContext = useCallback(() => {
    const { input, output, isError, mcpApp } = item.content;
    postToFrame({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-input',
      params: { arguments: input },
    });
    if (item.state === 'done') {
      postToFrame({
        jsonrpc: '2.0',
        method: 'ui/notifications/tool-result',
        params: {
          content: output ? [{ type: 'text', text: output }] : [],
          ...(mcpApp?.structuredContent && {
            structuredContent: mcpApp.structuredContent,
          }),
          ...(isError && { isError: true }),
        },
      });
    }
  }, [item.content, item.state, postToFrame]);

  // Push live theme/displayMode changes to the running widget without reloading it.
  useEffect(() => {
    if (!initializedRef.current) return;
    const variables = readThemeVars(containerRef.current);
    postToFrame({
      jsonrpc: '2.0',
      method: 'ui/notifications/host-context-changed',
      params: {
        theme,
        displayMode: expanded ? 'fullscreen' : 'inline',
        styles: { variables },
      },
    });
  }, [theme, expanded, postToFrame]);

  // Push updated tool result if the tool finishes after the widget initialized.
  useEffect(() => {
    if (!initializedRef.current) return;
    sendToolContext();
  }, [sendToolContext]);

  const latestRef = useRef({ sendToolContext, theme, expanded });
  latestRef.current = { sendToolContext, theme, expanded };

  // Handle MCP Apps JSON-RPC 2.0 postMessage requests strictly from this iframe.
  // Attached in useLayoutEffect so early `ui/initialize` messages from srcDoc are never missed.
  useLayoutEffect(() => {
    const path = `threads/${item.threadId}/mcp-app/${item.id}`;
    const replyOk = (id: string | number | null, result: unknown) =>
      postToFrame({ jsonrpc: '2.0', id, result });
    const replyErr = (
      id: string | number | null,
      code: number,
      message: string
    ) => postToFrame({ jsonrpc: '2.0', id, error: { code, message } });

    const onMessage = (event: MessageEvent) => {
      const win = iframeRef.current?.contentWindow;
      if (!win || event.source !== win) return;
      const msg = event.data as JsonRpcMessage | null;
      if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string')
        return;
      const params =
        msg.params && typeof msg.params === 'object' ? msg.params : {};
      const hasId = msg.id !== undefined;

      switch (msg.method) {
        case 'ui/initialize': {
          if (!hasId) return;
          const { theme: currentTheme, expanded: isExpanded } =
            latestRef.current;
          const variables = readThemeVars(containerRef.current);
          replyOk(msg.id!, {
            protocolVersion: PROTOCOL_VERSION,
            hostInfo: { name: 'Agent Kit', version: '0.6' },
            hostCapabilities: {
              openLinks: {},
              serverTools: {},
              serverResources: {},
            },
            hostContext: {
              theme: currentTheme,
              displayMode: isExpanded ? 'fullscreen' : 'inline',
              styles: { variables },
            },
          });
          return;
        }
        case 'ui/notifications/initialized': {
          initializedRef.current = true;
          latestRef.current.sendToolContext();
          return;
        }
        case 'ui/notifications/size-changed': {
          const next = Number(params.height);
          if (Number.isFinite(next) && next > 0) {
            setHeight(
              Math.max(MIN_HEIGHT, Math.min(MAX_INLINE_HEIGHT, Math.ceil(next)))
            );
          }
          return;
        }
        case 'ui/open-link': {
          const rawUrl =
            typeof params.url === 'string' ? params.url.trim() : '';
          let parsed: URL | null = null;
          try {
            const candidate = new URL(rawUrl);
            if (
              (candidate.protocol === 'http:' ||
                candidate.protocol === 'https:') &&
              !candidate.username &&
              !candidate.password
            ) {
              parsed = candidate;
            }
          } catch {
            parsed = null;
          }
          if (!parsed) {
            if (hasId)
              replyErr(
                msg.id!,
                -32602,
                'Only http and https links can be opened.'
              );
            return;
          }
          // Require explicit user click before opening external browser windows.
          setPendingLink(parsed.href);
          if (hasId) replyOk(msg.id!, {});
          return;
        }
        case 'tools/call': {
          if (!hasId) return;
          const tool = typeof params.name === 'string' ? params.name : '';
          const args =
            params.arguments &&
            typeof params.arguments === 'object' &&
            !Array.isArray(params.arguments)
              ? (params.arguments as Record<string, unknown>)
              : undefined;
          void client
            .call<McpAppToolResult>('POST', path, {
              action: 'callTool',
              tool,
              ...(args && { arguments: args }),
            })
            .then(
              (result) => replyOk(msg.id!, result),
              (error) =>
                replyErr(
                  msg.id!,
                  -32000,
                  (error as Error).message || 'Tool call failed.'
                )
            );
          return;
        }
        case 'resources/read': {
          if (!hasId) return;
          const uri = typeof params.uri === 'string' ? params.uri : '';
          void client
            .call<McpAppResource>('POST', path, { action: 'readResource', uri })
            .then(
              (res) =>
                replyOk(msg.id!, {
                  contents: [
                    { uri: res.uri, mimeType: res.mimeType, text: res.html },
                  ],
                }),
              (error) =>
                replyErr(
                  msg.id!,
                  -32000,
                  (error as Error).message || 'Could not read resource.'
                )
            );
          return;
        }
        case 'tools/get-info':
        case 'ui/tool-info': {
          if (!hasId) return;
          const tool = typeof params.name === 'string' ? params.name : '';
          void client
            .call<{ info: McpAppToolInfo | null }>('POST', path, {
              action: 'getToolInfo',
              tool,
            })
            .then(
              (res) => replyOk(msg.id!, res),
              (error) =>
                replyErr(
                  msg.id!,
                  -32000,
                  (error as Error).message || 'Could not look up tool info.'
                )
            );
          return;
        }
        default: {
          if (hasId)
            replyErr(msg.id!, -32601, `Unsupported method: ${msg.method}`);
        }
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [client, item.id, item.threadId, postToFrame]);

  const useProtocol = Boolean(globalThis.window?.desktop?.registerMcpApp);

  if (registerError) {
    return (
      <div className="px-3.5 py-3 text-xs text-muted-foreground">
        {registerError}
      </div>
    );
  }

  return (
    <div ref={containerRef} className="w-full">
      {pendingLink && (
        <div
          role="region"
          aria-label="Open external link"
          className="flex items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-xs"
        >
          <ExternalLink
            size={12}
            strokeWidth={1.75}
            className="shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            Open{' '}
            <span className="font-mono text-foreground">{pendingLink}</span>?
          </span>
          <a
            href={pendingLink}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 font-medium text-foreground underline underline-offset-2 hover:opacity-80"
            onClick={() => setPendingLink(null)}
          >
            Open
          </a>
          <button
            type="button"
            className="shrink-0 text-muted-foreground hover:text-foreground"
            onClick={() => setPendingLink(null)}
          >
            Dismiss
          </button>
        </div>
      )}
      {(!useProtocol || frameUrl) && (
        <iframe
          ref={iframeRef}
          title={title}
          sandbox={MCP_APP_SANDBOX}
          {...(useProtocol ? { src: frameUrl! } : { srcDoc: documentHtml })}
          className="block w-full border-0 bg-transparent"
          style={{
            height: expanded ? '70vh' : height,
            colorScheme: 'normal',
          }}
        />
      )}
    </div>
  );
}

/** Interactive MCP App card shown in the thread timeline for `ui://` tools. */
export function McpAppFrame({
  item,
  client,
}: {
  item: Item & { content: Extract<Item['content'], { kind: 'tool' }> };
  client: Client;
}) {
  const mcpApp = item.content.mcpApp;
  const [resource, setResource] = useState<McpAppResource | null>(() =>
    mcpApp?.html
      ? {
          uri: mcpApp.resourceUri,
          mimeType: 'text/html;profile=mcp-app',
          html: mcpApp.html,
          ...(mcpApp.csp && { csp: mcpApp.csp }),
        }
      : null
  );
  const [loading, setLoading] = useState(!mcpApp?.html);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  const resourceUri = mcpApp?.resourceUri;
  const inlineHtml = mcpApp?.html;
  const inlineCsp = mcpApp?.csp;

  useEffect(() => {
    if (!resourceUri) return;
    if (inlineHtml) {
      setResource({
        uri: resourceUri,
        mimeType: 'text/html;profile=mcp-app',
        html: inlineHtml,
        ...(inlineCsp && { csp: inlineCsp }),
      });
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void client
      .call<McpAppResource>(
        'GET',
        `threads/${item.threadId}/mcp-app/${item.id}`
      )
      .then(
        (res) => {
          if (cancelled) return;
          setResource(res);
          setLoading(false);
        },
        (err) => {
          if (cancelled) return;
          setError((err as Error).message || 'Could not load interactive app.');
          setLoading(false);
        }
      );
    return () => {
      cancelled = true;
    };
  }, [
    client,
    item.id,
    item.threadId,
    resourceUri,
    inlineHtml,
    inlineCsp,
    retryCount,
  ]);

  if (!mcpApp) return null;

  const title = `${mcpApp.server} · ${mcpApp.tool}`;

  return (
    <figure
      className="visual"
      aria-label={`Interactive app: ${title}`}
      data-testid={`mcp-app-frame-${mcpApp.server}`}
    >
      <figcaption className="flex items-center gap-2 border-b px-3 py-2">
        <Blocks
          size={14}
          strokeWidth={1.75}
          className="shrink-0 text-muted-foreground"
        />
        <span className="truncate font-medium">{mcpApp.tool}</span>
        <span className="truncate text-xs text-muted-foreground">
          {mcpApp.server}
        </span>
        <span className="flex-1" />
        <IconButton
          icon={EyeOff}
          label={`Hide interactive apps from ${mcpApp.server}`}
          tip={`Hide interactive apps from ${mcpApp.server}`}
          onClick={() => setMcpAppHidden(mcpApp.server, true)}
        />
        {resource && (
          <IconButton
            icon={Maximize2}
            label="Show large"
            onClick={() => setExpanded(true)}
          />
        )}
      </figcaption>
      {loading ? (
        <div className="flex h-24 items-center justify-center gap-2 text-xs text-muted-foreground">
          <Spin />
          <span>Loading interactive app…</span>
        </div>
      ) : error ? (
        <div className="flex items-center justify-between gap-3 px-3.5 py-3 text-xs text-muted-foreground">
          <span>{error}</span>
          <div className="flex shrink-0 items-center gap-3">
            <button
              type="button"
              className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-2 hover:opacity-80"
              onClick={() => setRetryCount((n) => n + 1)}
            >
              <RotateCw size={11} strokeWidth={1.75} />
              Retry
            </button>
            <button
              type="button"
              className="font-medium text-foreground underline underline-offset-2 hover:opacity-80"
              onClick={() => setMcpAppHidden(mcpApp.server, true)}
            >
              Show tool output
            </button>
          </div>
        </div>
      ) : (
        resource && (
          <SandboxFrame
            client={client}
            item={item}
            resource={resource}
            expanded={false}
            title={title}
          />
        )
      )}
      {expanded && resource && (
        <Base open onOpenChange={(open) => !open && setExpanded(false)}>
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
                onClick={() => setExpanded(false)}
              />
            </header>
            <div
              className="flex flex-1 items-center justify-center overflow-auto p-8"
              onClick={() => setExpanded(false)}
            >
              <div
                className="w-full max-w-[960px] overflow-hidden rounded-xl bg-background"
                onClick={(e) => e.stopPropagation()}
              >
                <SandboxFrame
                  client={client}
                  item={item}
                  resource={resource}
                  expanded
                  title={title}
                />
              </div>
            </div>
          </Base.Content>
        </Base>
      )}
    </figure>
  );
}
