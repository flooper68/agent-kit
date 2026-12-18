import { describe, expect, it } from 'vitest';
import type {
  Item,
  McpAppResource,
  McpAppToolInfo,
  McpAppToolResult,
  Thread,
} from '@agent-kit/protocol';
import {
  extractCsp,
  extractEmbeddedUiResource,
  extractResourceHtml,
  extractUiResourceUri,
  isAppCallable,
  isUiUri,
  MAX_MCP_APP_HTML,
  parseMcpToolName,
} from './mcp-apps.ts';
import { shorten } from './common.ts';
import { call, home } from './harness.ts';

const waitFor = async (check: () => Promise<boolean>, ms = 5_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Timed out waiting for condition.');
};

describe('mcp-apps helpers', () => {
  it('validates ui:// URIs, tool names, visibility, and HTTPS-only CSP', () => {
    expect(isUiUri('ui://demo/widget.html')).toBe(true);
    expect(isUiUri('https://example.com/widget.html')).toBe(false);
    expect(isUiUri('javascript:alert(1)')).toBe(false);
    expect(isUiUri('ui://bad uri/space')).toBe(false);

    expect(parseMcpToolName('mcp__charts__render')).toEqual({
      server: 'charts',
      tool: 'render',
    });
    expect(parseMcpToolName('Read')).toBeNull();

    expect(
      extractUiResourceUri({ ui: { resourceUri: 'ui://charts/bar.html' } })
    ).toBe('ui://charts/bar.html');
    expect(
      extractUiResourceUri({ 'ui/resourceUri': 'ui://legacy/view.html' })
    ).toBe('ui://legacy/view.html');
    expect(
      extractUiResourceUri({ ui: { resourceUri: 'https://bad.example' } })
    ).toBeNull();

    expect(isAppCallable(undefined)).toBe(true);
    expect(isAppCallable({ ui: { visibility: ['model', 'app'] } })).toBe(true);
    expect(isAppCallable({ ui: { visibility: ['model'] } })).toBe(false);
    expect(isAppCallable({ ui: 'invalid' })).toBe(false);
    expect(isAppCallable({ ui: [] })).toBe(false);

    expect(
      extractCsp({
        ui: {
          csp: {
            connectDomains: [
              'https://api.example.com/v1',
              'http://insecure.example.com',
              'https://user:pass@secret.example.com',
            ],
            resourceDomains: ['https://cdn.example.com'],
          },
        },
      })
    ).toEqual({
      connectDomains: ['https://api.example.com'],
      resourceDomains: ['https://cdn.example.com'],
    });
  });

  it('extracts embedded ui:// HTML resources and normalizes resources/read output', () => {
    const embedded = extractEmbeddedUiResource([
      { type: 'text', text: 'Summary' },
      {
        type: 'resource',
        resource: {
          uri: 'ui://notes/card.html',
          mimeType: 'text/html;profile=mcp-app',
          text: '<div>Card</div>',
        },
      },
    ]);
    expect(embedded).toEqual({
      uri: 'ui://notes/card.html',
      html: '<div>Card</div>',
    });

    const normalized = extractResourceHtml(
      [
        {
          uri: 'ui://notes/card.html',
          mimeType: 'text/html',
          blob: Buffer.from('<p>Decoded</p>').toString('base64'),
        },
      ],
      'ui://notes/fallback.html'
    );
    expect(normalized.html).toBe('<p>Decoded</p>');

    // Oversized embedded blob is skipped gracefully without throwing.
    const hugeBlob = 'A'.repeat(Math.ceil((MAX_MCP_APP_HTML * 4) / 3) + 64);
    expect(
      extractEmbeddedUiResource([
        {
          type: 'resource',
          resource: {
            uri: 'ui://notes/huge.html',
            mimeType: 'text/html',
            blob: hugeBlob,
          },
        },
      ])
    ).toBeNull();

    // shorten() strips oversized inline mcpApp.html while preserving descriptor metadata.
    const longHtml = `<p>${'x'.repeat(3000)}</p>`;
    const shortened = shorten({
      id: 'i_1',
      threadId: 't_1',
      order: 1,
      turn: 1,
      state: 'done',
      createdAt: 1,
      seq: 1,
      content: {
        kind: 'tool',
        callId: 'c_1',
        name: 'mcp__notes__card',
        input: {},
        output: 'ok',
        mcpApp: {
          server: 'notes',
          tool: 'card',
          resourceUri: 'ui://notes/card.html',
          html: longHtml,
        },
      },
    });
    expect(shortened.content.kind === 'tool' && shortened.content.short).toBe(
      true
    );
    expect(
      shortened.content.kind === 'tool' && shortened.content.mcpApp?.html
    ).toBeUndefined();
    expect(
      shortened.content.kind === 'tool' && shortened.content.mcpApp?.resourceUri
    ).toBe('ui://notes/card.html');
  });
});

describe('mcp-apps service routes', () => {
  it('loads ui:// resources, enforces server scoping + callable + readOnly, and never wakes stopped sessions', async () => {
    const thread = await call<Thread>('POST', 'threads', {
      agent: 'fake',
      folder: home,
      message: { text: 'mcp-app demo-ui counter' },
    });
    await waitFor(
      async () =>
        (await call<Thread>('GET', `threads/${thread.id}`)).status === 'idle'
    );

    const { items } = await call<{ items: Item[] }>(
      'GET',
      `threads/${thread.id}/items`
    );
    const toolItem = items.find(
      (i) => i.content.kind === 'tool' && i.content.mcpApp
    );
    expect(toolItem).toBeDefined();
    const itemId = toolItem!.id;

    // Fetch UI HTML via GET.
    const resource = await call<McpAppResource>(
      'GET',
      `threads/${thread.id}/mcp-app/${itemId}`
    );
    expect(resource.uri).toBe('ui://demo-ui/counter.html');
    expect(resource.html).toContain('Increment');

    // Non-ui:// URI is rejected.
    await expect(
      call(
        'GET',
        `threads/${thread.id}/mcp-app/${itemId}?uri=${encodeURIComponent('https://evil.example/x.html')}`
      )
    ).rejects.toThrow(/ui:\/\//);

    // Server-scoped readResource succeeds for the producing server and fails for another.
    const statusRes = await call<McpAppResource>(
      'POST',
      `threads/${thread.id}/mcp-app/${itemId}`,
      { action: 'readResource', uri: 'ui://demo-ui/status.html' }
    );
    expect(statusRes.html).toContain('Resource ok');

    await expect(
      call('POST', `threads/${thread.id}/mcp-app/${itemId}`, {
        action: 'readResource',
        uri: 'ui://other-server/secret.html',
      })
    ).rejects.toThrow(/Unknown MCP App resource/);

    // getToolInfo reports callable & readOnly accurately.
    const incInfo = await call<{ info: McpAppToolInfo | null }>(
      'POST',
      `threads/${thread.id}/mcp-app/${itemId}`,
      { action: 'getToolInfo', tool: 'increment' }
    );
    expect(incInfo.info).toMatchObject({ readOnly: true, callable: true });

    // callTool works for callable + readOnly tools.
    const called = await call<McpAppToolResult>(
      'POST',
      `threads/${thread.id}/mcp-app/${itemId}`,
      { action: 'callTool', tool: 'increment', arguments: { current: 5 } }
    );
    expect(called.structuredContent).toEqual({ count: 6 });

    // callTool rejects write tools (readOnly: false) and non-callable tools (callable: false).
    await expect(
      call('POST', `threads/${thread.id}/mcp-app/${itemId}`, {
        action: 'callTool',
        tool: 'write_secret',
        arguments: {},
      })
    ).rejects.toThrow(/not read-only/);

    await expect(
      call('POST', `threads/${thread.id}/mcp-app/${itemId}`, {
        action: 'callTool',
        tool: 'model_only',
        arguments: {},
      })
    ).rejects.toThrow(/not allowed/);

    // Settling the thread closes its session; subsequent MCP App calls return 409 and never wake it.
    await call('PATCH', `threads/${thread.id}`, { archived: true });
    await expect(
      call('POST', `threads/${thread.id}/mcp-app/${itemId}`, {
        action: 'callTool',
        tool: 'increment',
        arguments: { current: 6 },
      })
    ).rejects.toThrow(/not running/);
    await expect(
      call('GET', `threads/${thread.id}/mcp-app/${itemId}`)
    ).rejects.toThrow(/not running/);
  });
});
