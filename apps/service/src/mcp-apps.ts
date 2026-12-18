import type { McpAppCsp, McpAppResource } from '@agent-kit/protocol';
import { UserError } from './common.ts';

/** Upper bound on an MCP App HTML resource (1.5 MB). */
export const MAX_MCP_APP_HTML = 1_500_000;
const MAX_URI_LEN = 2048;
const MAX_CSP_DOMAINS = 24;

type RecordObj = Record<string, unknown>;

const asObject = (value: unknown): RecordObj | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as RecordObj)
    : null;

/** Validates a SEP-1865 `ui://` resource URI. */
export function isUiUri(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length < 6 || value.length > MAX_URI_LEN) return false;
  if (!value.startsWith('ui://')) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return false;
  }
  return !/\s/.test(value);
}

/** Parses `mcp__<server>__<tool>` into `{ server, tool }`. */
export function parseMcpToolName(
  name: string
): { server: string; tool: string } | null {
  if (!name.startsWith('mcp__')) return null;
  const rest = name.slice(5);
  const sep = rest.indexOf('__');
  if (sep <= 0 || sep + 2 >= rest.length) return null;
  const server = rest.slice(0, sep);
  const tool = rest.slice(sep + 2);
  return { server, tool };
}

/** Extracts a valid `ui://` URI from `_meta.ui.resourceUri` or `_meta['ui/resourceUri']`. */
export function extractUiResourceUri(meta: unknown): string | null {
  const obj = asObject(meta);
  if (!obj) return null;
  const ui = asObject(obj.ui);
  if (ui && isUiUri(ui.resourceUri)) return ui.resourceUri;
  if (isUiUri(obj['ui/resourceUri'])) return obj['ui/resourceUri'];
  return null;
}

/**
 * Checks whether an MCP tool may be invoked by an interactive UI widget
 * according to SEP-1865 `_meta.ui.visibility`.
 */
export function isAppCallable(meta: unknown): boolean {
  const obj = asObject(meta);
  if (!obj || obj.ui === undefined || obj.ui === null) return true;
  const ui = asObject(obj.ui);
  if (!ui) return false;
  if (ui.visibility === undefined || ui.visibility === null) return true;
  if (!Array.isArray(ui.visibility)) return false;
  return ui.visibility.includes('app');
}

const cleanHttpsOrigins = (list: unknown): string[] | undefined => {
  if (!Array.isArray(list)) return undefined;
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string' || out.length >= MAX_CSP_DOMAINS) continue;
    try {
      const parsed = new URL(item.trim());
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password)
        continue;
      if (!out.includes(parsed.origin)) out.push(parsed.origin);
    } catch {
      // Ignore malformed domain entries.
    }
  }
  return out.length ? out : undefined;
};

/** Extracts sanitized HTTPS-only CSP domain allowlists from `_meta.ui.csp`. */
export function extractCsp(meta: unknown): McpAppCsp | undefined {
  const ui = asObject(asObject(meta)?.ui);
  const csp = asObject(ui?.csp);
  if (!csp) return undefined;
  const connectDomains = cleanHttpsOrigins(csp.connectDomains);
  const resourceDomains = cleanHttpsOrigins(csp.resourceDomains);
  const frameDomains = cleanHttpsOrigins(csp.frameDomains);
  if (!connectDomains && !resourceDomains && !frameDomains) return undefined;
  return {
    ...(connectDomains && { connectDomains }),
    ...(resourceDomains && { resourceDomains }),
    ...(frameDomains && { frameDomains }),
  };
}

const isHtmlMime = (mime: unknown) =>
  typeof mime === 'string' && /^text\/html(\s*;|$)/i.test(mime.trim());

const decodeHtml = (entry: RecordObj, throwOnLarge: boolean): string | null => {
  if (typeof entry.text === 'string') {
    if (Buffer.byteLength(entry.text, 'utf8') > MAX_MCP_APP_HTML) {
      if (throwOnLarge)
        throw new UserError('The MCP App resource is too large.', 413);
      return null;
    }
    return entry.text;
  }
  if (typeof entry.blob === 'string') {
    if (entry.blob.length > Math.ceil((MAX_MCP_APP_HTML * 4) / 3) + 16) {
      if (throwOnLarge)
        throw new UserError('The MCP App resource is too large.', 413);
      return null;
    }
    const decoded = Buffer.from(entry.blob, 'base64').toString('utf8');
    if (Buffer.byteLength(decoded, 'utf8') > MAX_MCP_APP_HTML) {
      if (throwOnLarge)
        throw new UserError('The MCP App resource is too large.', 413);
      return null;
    }
    return decoded;
  }
  return null;
};

/**
 * Extracts an embedded `ui://` HTML resource block from an MCP tool result's
 * `content` array, if the server included one inline. Never throws on oversized data.
 */
export function extractEmbeddedUiResource(
  blocks: unknown
): { uri: string; html: string; csp?: McpAppCsp } | null {
  if (!Array.isArray(blocks)) return null;
  for (const raw of blocks) {
    const block = asObject(raw);
    if (!block || block.type !== 'resource') continue;
    const res = asObject(block.resource);
    if (!res || !isUiUri(res.uri)) continue;
    if (res.mimeType !== undefined && !isHtmlMime(res.mimeType)) continue;
    const html = decodeHtml(res, false);
    if (!html) continue;
    const csp = extractCsp(res._meta ?? block._meta);
    return { uri: res.uri, html, ...(csp && { csp }) };
  }
  return null;
}

/** Normalizes a `resources/read` response array into a validated `McpAppResource`. */
export function extractResourceHtml(
  contents: unknown,
  fallbackUri: string
): McpAppResource {
  if (!Array.isArray(contents) || contents.length === 0)
    throw new UserError('The MCP server returned no UI content.', 404);
  for (const raw of contents) {
    const entry = asObject(raw);
    if (!entry) continue;
    if (entry.mimeType !== undefined && !isHtmlMime(entry.mimeType)) continue;
    const html = decodeHtml(entry, true);
    if (html === null) continue;
    const uri = isUiUri(entry.uri) ? entry.uri : fallbackUri;
    const mimeType =
      typeof entry.mimeType === 'string' && entry.mimeType.trim()
        ? entry.mimeType.trim()
        : 'text/html;profile=mcp-app';
    const csp = extractCsp(entry._meta);
    return { uri, mimeType, html, ...(csp && { csp }) };
  }
  throw new UserError(
    'The MCP server did not return an HTML UI resource.',
    415
  );
}
