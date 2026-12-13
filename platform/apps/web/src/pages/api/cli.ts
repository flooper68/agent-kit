import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { InputError, keyCaller, permitted } from '@agent-kit/features';
import { bearer, oauthClient, disconnect } from '../../server/client-auth';
import { actions } from '../../server/actions';

const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('tools') }),
  z.strictObject({ action: z.literal('logout') }),
  z.strictObject({
    action: z.literal('call'),
    name: z.string(),
    input: z.record(z.string(), z.unknown()),
  }),
]);

export const POST: APIRoute = async ({ request }) => {
  const error = (status: number, error: string) =>
    Response.json({ error }, { status });
  const token = bearer(request);
  if (!token) return error(401, 'Authorization required.');
  const oauth = token.startsWith('ak_') ? null : await oauthClient(token);
  const caller = oauth?.caller ?? (await keyCaller(env.DB, token));
  if (!caller) return error(401, 'Authorization required.');
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json')
    return error(415, 'Expected JSON.');
  const parsed = command.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return error(400, 'Unknown command.');
  const body = parsed.data;
  if (body.action === 'logout') {
    if (!oauth) return error(403, 'Revoke API keys in Settings.');
    await disconnect(caller.user, oauth.authInfo.clientId);
    return Response.json({ disconnected: true });
  }
  const tools = actions(caller, 'CLI client');
  if ('permissions' in caller)
    for (const name of tools.keys())
      if (!permitted(caller.permissions, name)) tools.delete(name);
  if (body.action === 'tools')
    return Response.json(
      Array.from(tools, ([name, t]) => ({
        name,
        description: t.description,
        inputSchema: z.toJSONSchema(t.inputSchema, { io: 'input' }),
      }))
    );
  const tool = tools.get(body.name);
  if (!tool && 'permissions' in caller)
    return error(403, 'Action unavailable for this API key.');
  if (!tool) return error(404, 'Unknown action. Run ak tools.');
  try {
    return Response.json((await tool.run(body.input)) ?? null);
  } catch (e) {
    return e instanceof InputError
      ? error(400, e.message)
      : error(500, 'Operation unavailable.');
  }
};
