// Public smoke checks only. The owner signs in through a browser.
import assert from 'node:assert/strict';
const origin = process.argv[2] || 'https://agent-kit.flooper.me';
async function check(path, status) {
  const res = await fetch(new URL(path, origin), {
    signal: AbortSignal.timeout(15000),
    redirect: 'manual',
  });
  assert.equal(res.status, status, path + ' returned ' + res.status);
  console.log(status, path);
  return res;
}
const health = await check('/health/ready', 200);
assert.equal((await health.json()).status, 'pass');
const site = await check('/', 200);
assert.match(await site.text(), /Agent Kit/);
const login = await check('/sign-in', 200);
assert.match(login.headers.get('cache-control') || '', /no-store/);
const loginHTML = await login.text();
assert.match(loginHTML, /Email me a code/);
for (const file of ['console.js', 'console.css', 'icons.svg']) {
  if (file !== 'icons.svg')
    assert.ok(loginHTML.includes('/console-ui/' + file));
  const asset = await check('/console-ui/' + file, 200);
  assert.ok(!(asset.headers.get('content-type') || '').includes('text/html'));
}
await check('/api/chat', 401);
const app = await check('/app', 302);
assert.equal(
  new URL(app.headers.get('location'), origin).href,
  new URL('/sign-in', origin).href
);
await check('/sign-up', 404);
await check('/api/receipt', 401);
for (const page of [
  'threads',
  'overview',
  'settings',
  'machines',
  'triggers',
  'activity',
  'roles',
  'connections',
  'providers',
  'credentials',
  'environments',
]) {
  const response = await check('/' + page, 302);
  assert.equal(
    new URL(response.headers.get('location'), origin).pathname,
    '/sign-in'
  );
}

for (const path of ['/cases', '/missions', '/limits', '/api/artifacts'])
  await check(path, 404);
await check('/mcp', 401);
assert.equal(
  (
    await fetch(new URL('/api/cli', origin), {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    })
  ).status,
  401
);
console.log('401 POST /api/cli');
await check('/.well-known/oauth-protected-resource/mcp', 200);
await check('/.well-known/oauth-authorization-server/api/auth', 200);
