#!/usr/bin/env node
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const commands = {
  workflows: {
    list: 'list_workspaces',
    start: 'start_implementation',
    status: 'workflow_status',
    cancel: 'cancel_implementation',
  },
  providers: { list: 'list_providers', link: 'manage_credentials' },
  setup: { status: 'get_setup', link: 'manage_credentials' },
  threads: {
    list: 'list_threads',
    read: 'read_thread',
    send: 'send_message',
    start: 'start_environment_thread',
    role: 'start_thread',
    delegate: 'request_child',
  },
  roles: { list: 'list_roles', draft: 'draft_role' },
  environments: {
    list: 'list_environments',
    create: 'create_environment',
    test: 'test_environment',
  },
  credentials: {
    list: 'list_credentials',
    bindings: 'list_credential_bindings',
    manage: 'manage_credentials',
  },
};
const usage =
  `Agent Kit · manage your workspace
  ak login [--no-browser]       Authorize in a browser
  ak status | logout            Check access or disconnect OAuth
  ak tools                      Discover actions
  ak help ACTION                Show the live JSON schema
  ak call ACTION [JSON|-]       Invoke any action with JSON or stdin
  ak GROUP COMMAND [JSON|-]
` +
  Object.entries(commands)
    .map(
      ([group, names]) => '    ' + group + ' ' + Object.keys(names).join(' | ')
    )
    .join('\n') +
  `

Examples
  ak setup status
  ak threads start '{"title":"Plan a review"}'
  ak environments create '{"name":"Review","repository":"flooper68/agent-kit"}'
  ak help manage_credentials

AK_API_KEY overrides login for automation. Use an Agent Kit key from
Settings → Connections. Never supply provider secrets. Results are JSON.`;

const base = process.env.AK_URL || 'https://agent-kit.flooper.me';
const dir = join(homedir(), '.agent-kit', 'cli');
const hash = (value) => createHash('sha256').update(value).digest('base64url');
const file = join(dir, hash(base) + '.json');
const random = () => randomBytes(32).toString('base64url');
const fail = (message) => {
  throw new Error(message);
};
async function post(path, body, token) {
  const response = await fetch(base + path, {
    method: 'POST',
    redirect: 'error',
    headers: {
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(body instanceof URLSearchParams
        ? {}
        : { 'content-type': 'application/json' }),
    },
    body: body instanceof URLSearchParams ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(path === '/api/cli' ? 600000 : 30000),
  });
  if (response.status === 401)
    fail('Access denied. Check AK_API_KEY or run ak login.');
  if (!response.ok) {
    const detail =
      path === '/api/cli' ? await response.json().catch(() => null) : null;
    fail(detail?.error || 'Request failed (' + response.status + ').');
  }
  return response.json();
}
async function login(manual) {
  if (process.env.AK_API_KEY) fail('Unset AK_API_KEY before logging in.');
  const state = random(),
    verifier = random();
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let timer;
  try {
    const host = '127.0.0.1:' + server.address().port;
    const redirect_uri = 'http://' + host + '/callback';
    const scope = 'openid',
      resource = base + '/mcp';
    const { client_id } = await post('/api/auth/oauth2/register', {
      application_type: 'native',
      client_name: 'Agent Kit CLI ' + state.slice(0, 6),
      redirect_uris: [redirect_uri],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code'],
      response_types: ['code'],
      scope,
      resources: [resource],
    });
    const params = new URLSearchParams({
      client_id,
      redirect_uri,
      response_type: 'code',
      scope,
      resource,
      state,
      prompt: 'consent',
      code_challenge: hash(verifier),
      code_challenge_method: 'S256',
    });
    const url = base + '/api/auth/oauth2/authorize?' + params;
    const code = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Login timed out.')), 300000);
      server.on('request', (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        let target;
        try {
          target = new URL(req.url, redirect_uri);
        } catch {
          return res.writeHead(400).end();
        }
        if (
          req.method !== 'GET' ||
          req.headers.host !== host ||
          target.origin !== 'http://' + host ||
          target.pathname !== '/callback' ||
          target.searchParams.get('state') !== state
        )
          return res.writeHead(400).end('Unexpected callback.');
        const code = target.searchParams.get('code');
        res.end('Return to the terminal to check the login result.');
        if (!code || target.searchParams.has('error'))
          reject(new Error('Access was declined.'));
        else resolve(code);
      });
      console.error('Open this link on this computer to sign in:\n' + url);
      if (!manual) {
        const command =
          process.platform === 'darwin'
            ? 'open'
            : process.platform === 'win32'
              ? 'rundll32'
              : 'xdg-open';
        const child = spawn(
          command,
          command === 'rundll32' ? ['url.dll,FileProtocolHandler', url] : [url],
          { stdio: 'ignore' }
        );
        child.on('error', () => console.error('Open the link above manually.'));
        child.unref();
      }
    });
    const { access_token, expires_in } = await post(
      '/api/auth/oauth2/token',
      new URLSearchParams({
        grant_type: 'authorization_code',
        client_id,
        code,
        code_verifier: verifier,
        redirect_uri,
        resource,
      })
    );
    if (!access_token || !(expires_in > 0)) fail('Login unsuccessful.');
    await post('/api/cli', { action: 'tools' }, access_token);
    const expires = Date.now() + expires_in * 1000;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = file + '.' + random();
    await writeFile(tmp, JSON.stringify({ access_token, expires }), {
      mode: 0o600,
      flag: 'wx',
    });
    await rename(tmp, file);
    return {
      server: base,
      login: 'OAuth',
      expires: new Date(expires).toISOString(),
    };
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}
async function main([command, sub, arg, ...rest]) {
  if (
    !command ||
    command === '--help' ||
    command === '-h' ||
    (command === 'help' && !sub)
  )
    return console.log(usage);
  const origin = new URL(base);
  if (
    origin.origin !== base ||
    !(
      origin.protocol === 'https:' ||
      (origin.protocol === 'http:' && origin.hostname === '127.0.0.1')
    )
  )
    fail(
      'AK_URL must be an HTTPS origin or local http://127.0.0.1:PORT without a trailing slash.'
    );
  if (rest.length) fail('Too many arguments. See ak --help.');
  if (command === 'login' && !arg && (!sub || sub === '--no-browser'))
    return login(!!sub);
  const action =
    command === 'call'
      ? sub
      : Object.hasOwn(commands, command) &&
          Object.hasOwn(commands[command], sub)
        ? commands[command][sub]
        : null;
  if (
    !action &&
    !(command === 'help' && sub && !arg) &&
    !(['status', 'logout', 'tools'].includes(command) && !sub)
  )
    fail('Unknown command. See ak --help.');
  const key = process.env.AK_API_KEY;
  if (key && !/^ak_[a-f0-9]{64}$/.test(key))
    fail('Expected an Agent Kit API key from Settings → Connections.');
  if (command === 'logout' && key)
    fail('Unset AK_API_KEY. Revoke keys in Settings → Connections.');
  let token = key,
    expires;
  if (!key) {
    let session;
    try {
      session = JSON.parse(await readFile(file, 'utf8'));
    } catch {
      fail('Run ak login or set AK_API_KEY.');
    }
    expires = session.expires;
    token = session.access_token;
    if (!token || !(expires > Date.now())) {
      if (command === 'logout') {
        await unlink(file);
        return { loggedOut: true };
      }
      fail('Login expired. Run ak login.');
    }
  }
  if (command === 'logout') {
    let disconnected = false;
    try {
      await post('/api/cli', { action: 'logout' }, token);
      disconnected = true;
    } catch {
      console.error(
        'Local login removed. Check the grant in Settings → Connections.'
      );
      process.exitCode = 1;
    }
    await unlink(file);
    return { loggedOut: true, disconnected };
  }
  if (!action) {
    const tools = await post('/api/cli', { action: 'tools' }, token);
    if (command === 'status')
      return {
        server: base,
        login: key ? 'API key' : 'OAuth',
        ...(expires ? { expires: new Date(expires).toISOString() } : {}),
      };
    if (command === 'help')
      return tools.find((t) => t.name === sub) ?? fail('Unknown action.');
    return tools.map(({ name, description }) => ({ name, description }));
  }
  let input;
  try {
    let data = arg ?? '{}';
    if (arg === '-') {
      data = '';
      process.stdin.setEncoding('utf8');
      for await (const chunk of process.stdin) data += chunk;
    }
    input = JSON.parse(data);
  } catch {
    fail('Expected JSON input. Use ak help ACTION.');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input))
    fail('Expected a JSON object.');
  if (
    ['send_message', 'request_child', 'start_implementation'].includes(
      action
    ) &&
    !Object.hasOwn(input, 'request')
  )
    input.request = randomUUID();
  if (['setup', 'providers'].includes(command) && sub === 'link')
    input = { change: { ...input, provider: 'claude', action: 'link' } };
  return post('/api/cli', { action: 'call', name: action, input }, token);
}
try {
  const result = await main(process.argv.slice(2));
  if (result !== undefined) console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error('ak: ' + error.message);
  process.exitCode = 1;
}
