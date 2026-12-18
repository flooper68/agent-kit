import { describe, expect, it } from 'vitest';
import type { Item } from '@agent-kit/protocol';
import {
  buildMcpAppCsp,
  buildMcpAppDocument,
  MCP_APP_SANDBOX,
} from './McpAppFrame.tsx';
import { toRows } from './messages.ts';

describe('McpAppFrame security helpers', () => {
  it('never grants allow-same-origin alongside allow-scripts', () => {
    expect(MCP_APP_SANDBOX).toContain('allow-scripts');
    expect(MCP_APP_SANDBOX).not.toContain('allow-same-origin');
  });

  it('builds a locked-down CSP by default and strips non-HTTPS origins', () => {
    const base = buildMcpAppCsp();
    expect(base).toContain("default-src 'none'");
    expect(base).toContain("connect-src 'none'");
    expect(base).toContain("frame-src 'none'");
    expect(base).toContain("base-uri 'none'");
    expect(base).toContain("form-action 'none'");

    const custom = buildMcpAppCsp({
      connectDomains: [
        'https://api.example.com/path',
        'http://127.0.0.1:4780',
        'javascript:alert(1)',
      ],
      resourceDomains: ['https://cdn.example.com'],
    });
    expect(custom).toContain('connect-src https://api.example.com');
    expect(custom).not.toContain('127.0.0.1');
    expect(custom).not.toContain('javascript:');
    expect(custom).toContain('https://cdn.example.com');
  });

  it('injects CSP and theme variables into HTML documents with or without <head>', () => {
    const withHead = buildMcpAppDocument(
      '<!doctype html><html><head><title>App</title></head><body>Hi</body></html>',
      undefined,
      { '--foreground': 'hsl(0 0% 10%)' },
      'light'
    );
    expect(withHead).toContain('http-equiv="Content-Security-Policy"');
    expect(withHead).toContain('--foreground:hsl(0 0% 10%)');

    const fragment = buildMcpAppDocument(
      '<div>Widget</div>',
      undefined,
      { '--background': 'hsl(0 0% 5%)' },
      'dark'
    );
    expect(fragment).toContain('color-scheme:dark');
    expect(fragment).toContain('<div>Widget</div>');
  });

  it('only routes completed, approved, non-error MCP tool calls to mcp_app rows', () => {
    const makeTool = (
      id: string,
      state: Item['state'],
      isError = false
    ): Item => ({
      id,
      threadId: 't_1',
      order: Number(id.slice(2)),
      turn: 1,
      state,
      createdAt: 1,
      seq: 1,
      content: {
        kind: 'tool',
        callId: `c_${id}`,
        name: 'mcp__demo__widget',
        input: {},
        output: 'ok',
        isError,
        mcpApp: {
          server: 'demo',
          tool: 'widget',
          resourceUri: 'ui://demo/widget.html',
        },
      },
    });

    const rows = toRows([
      makeTool('i_1', 'done', false),
      makeTool('i_2', 'open', false),
      makeTool('i_3', 'cancelled', false),
      makeTool('i_4', 'done', true),
      makeTool('i_5', 'done', false),
      {
        id: 'i_6',
        threadId: 't_1',
        order: 6,
        turn: 1,
        state: 'done',
        createdAt: 2,
        seq: 2,
        content: {
          kind: 'approval',
          title: 'Use widget',
          tool: 'mcp__demo__widget',
          input: {},
          callId: 'c_i_5',
          answer: { kind: 'approval', approved: false },
        },
      },
    ]);

    const appRows = rows.filter((r) => r.kind === 'mcp_app');
    expect(appRows).toHaveLength(1);
    expect(appRows[0]!.key).toBe('i_1');
  });
});
