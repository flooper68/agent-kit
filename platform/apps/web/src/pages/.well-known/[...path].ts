import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { auth } from '../../server/auth';
export const GET: APIRoute = async ({ request }) => {
  const instance = auth(env);
  await instance.$context;
  return instance.handler(request);
};
