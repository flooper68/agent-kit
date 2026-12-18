import { describe, expect, it } from 'vitest';
import { buildMcpAppCspHeader, McpAppStore } from './mcpApps.ts';

describe('McpAppStore', () => {
  it('registers HTML under mcp-app://<uuid>/app.html with strict CSP headers and releases cleanly', async () => {
    const store = new McpAppStore();
    const { id, url } = store.register('<html><body>Hello</body></html>', {
      connectDomains: ['https://api.example.com/v1', 'http://127.0.0.1:4780'],
    });
    expect(url).toBe(`mcp-app://${id}/app.html`);

    const res = store.handle(new Request(url));
    expect(store.hasUrl(url)).toBe(true);
    expect(store.hasUrl(`mcp-app://${id}/other.html`)).toBe(false);
    expect(store.hasUrl('https://example.com')).toBe(false);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain(
      'connect-src https://api.example.com'
    );
    expect(res.headers.get('content-security-policy')).not.toContain(
      '127.0.0.1'
    );
    expect(await res.text()).toBe('<html><body>Hello</body></html>');

    // Non-GET and wrong paths are rejected.
    expect(store.handle(new Request(url, { method: 'POST' })).status).toBe(405);
    expect(store.handle(new Request(`mcp-app://${id}/other.html`)).status).toBe(
      404
    );

    // Release removes it immediately.
    store.release(id);
    expect(store.handle(new Request(url)).status).toBe(404);
  });

  it('rejects oversized HTML and locks down default CSP', () => {
    const store = new McpAppStore();
    expect(() => store.register('x'.repeat(2_000_001))).toThrow(/size limit/);
    const header = buildMcpAppCspHeader();
    expect(header).toContain("default-src 'none'");
    expect(header).toContain("connect-src 'none'");
    expect(header).toContain("base-uri 'none'");
  });
});
