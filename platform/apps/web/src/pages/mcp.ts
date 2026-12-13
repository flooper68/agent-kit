import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { InputError } from '@agent-kit/features';
import { actions } from '../server/actions';
import { bearer, oauthClient } from '../server/client-auth';

export const ALL: APIRoute = async ({ request }) => {
  const token = bearer(request);
  const client = token && (await oauthClient(token));
  if (!client)
    return new Response(null, {
      status: 401,
      headers: {
        'WWW-Authenticate':
          'Bearer resource_metadata="' +
          env.APP_URL +
          '/.well-known/oauth-protected-resource/mcp"',
      },
    });
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'agent-kit', version: '1.0.0' });
    for (const [name, { run, ...spec }] of actions(
      client.caller,
      'MCP client'
    )) {
      server.registerTool(name, spec, async (input: unknown) => {
        try {
          return {
            content: [
              { type: 'text' as const, text: JSON.stringify(await run(input)) },
            ],
          };
        } catch (e) {
          return {
            isError: true,
            content: [
              {
                type: 'text' as const,
                text:
                  e instanceof InputError ? e.message : 'Operation unavailable',
              },
            ],
          };
        }
      });
    }
    return server;
  });
  return handler.fetch(request, { authInfo: client.authInfo });
};
