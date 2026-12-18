import { randomUUID } from 'node:crypto';
import type { McpAppCsp } from '@agent-kit/protocol';

const MAX_ENTRIES = 64;
const MAX_HTML_BYTES = 2_000_000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const cleanHttpsOrigin = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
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
  (Array.isArray(domains) ? domains : [])
    .slice(0, 24)
    .map(cleanHttpsOrigin)
    .filter((v): v is string => Boolean(v))
    .join(' ');

/** Builds a strict Content-Security-Policy header for an isolated `mcp-app://` document. */
export function buildMcpAppCspHeader(csp?: McpAppCsp): string {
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

interface StoredApp {
  html: string;
  cspHeader: string;
}

/**
 * In-memory registry backing the `mcp-app://<uuid>/app.html` Electron protocol
 * so untrusted MCP App widgets run in an isolated origin with their own strict
 * CSP header instead of weakening the host window's `default-src 'self'` CSP.
 */
export class McpAppStore {
  private readonly entries = new Map<string, StoredApp>();

  register(html: string, csp?: McpAppCsp): { id: string; url: string } {
    if (
      typeof html !== 'string' ||
      Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES
    ) {
      throw new Error('MCP App HTML exceeds size limit.');
    }
    while (this.entries.size >= MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (!oldest) break;
      this.entries.delete(oldest);
    }
    const id = randomUUID();
    this.entries.set(id, {
      html,
      cspHeader: buildMcpAppCspHeader(csp),
    });
    return { id, url: `mcp-app://${id}/app.html` };
  }

  release(id: string) {
    if (typeof id === 'string') this.entries.delete(id);
  }

  clear() {
    this.entries.clear();
  }

  /** True when `rawUrl` matches an actively registered `mcp-app://<uuid>/app.html` entry. */
  hasUrl(rawUrl: string): boolean {
    try {
      const url = new URL(rawUrl);
      return (
        url.protocol === 'mcp-app:' &&
        url.pathname === '/app.html' &&
        UUID_RE.test(url.hostname) &&
        this.entries.has(url.hostname)
      );
    } catch {
      return false;
    }
  }

  handle(request: Request): Response {
    if (request.method !== 'GET') {
      return new Response('Method Not Allowed', { status: 405 });
    }
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
    const id = url.hostname;
    if (
      url.protocol !== 'mcp-app:' ||
      url.pathname !== '/app.html' ||
      !UUID_RE.test(id)
    ) {
      return new Response('Not Found', { status: 404 });
    }
    const entry = this.entries.get(id);
    if (!entry) return new Response('Not Found', { status: 404 });
    return new Response(entry.html, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': entry.cspHeader,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      },
    });
  }
}
