import type { APIRoute } from 'astro';
export const GET: APIRoute = ({ url, redirect }) => {
  const flow = new URLSearchParams();
  for (const field of [
    'client_id',
    'redirect_uri',
    'response_type',
    'code_challenge',
    'code_challenge_method',
    'scope',
    'resource',
    'state',
    'nonce',
  ]) {
    const value = url.searchParams.get(field);
    if (value !== null) flow.set(field, value);
  }
  flow.set('prompt', 'consent');
  return redirect('/sign-in?flow=' + encodeURIComponent(flow.toString()));
};
