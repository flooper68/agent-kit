import { validReview, type ReviewConfig } from './review-config';
import { field, InputError } from './threads';
export const destinations = {
  'Mac controller': {
    isolation: 'Trusted host',
    egress: 'Host network',
    ingress: 'Outbound controller',
  },
  'Office GPU': {
    isolation: 'Trusted host',
    egress: 'Host network',
    ingress: 'Outbound controller',
  },
  'Cloud sandbox': {
    isolation: 'Isolated container',
    egress: 'GitHub and Anthropic HTTPS',
    ingress: 'Private',
  },
  'SSH host': {
    isolation: 'Trusted host',
    egress: 'Host network',
    ingress: 'Outbound controller',
  },
  Kubernetes: {
    isolation: 'Requires VM runtime',
    egress: 'Deny by default',
    ingress: 'Private',
  },
};
export type Environment = {
  id: string;
  name: string;
  revision: number;
  target: keyof typeof destinations;
  profile: string;
  isolation: string;
  ingress: string;
  egress: string;
  connectors: string;
  review: string | null;
  created: number;
  revoked: number | null;
};
export const connectors = ['Brain', 'Jira', 'GitHub', 'ElevenLabs'];
export function profileName(text: string) {
  if (!/^[a-z][a-z0-9_-]{0,30}$/.test(text))
    throw new InputError(
      'Use a profile alias with lowercase letters, digits or hyphens. Never enter a credential.'
    );
  return text;
}
export async function listEnvironments(db: D1Database) {
  return (
    await db
      .prepare('SELECT * FROM environments ORDER BY created DESC')
      .all<Environment>()
  ).results;
}
export async function editEnvironment(db: D1Database, form: FormData) {
  const action = field(form, 'action');
  if (action === 'revoke') {
    await db
      .prepare(
        'UPDATE environments SET revoked=? WHERE id=? AND revoked IS NULL'
      )
      .bind(Date.now(), field(form, 'id'))
      .run();
    return;
  }
  if (action !== 'publish') throw new InputError('Unknown action');
  const name = field(form, 'name', 60);
  const profile =
    form.get('target') === 'Cloud sandbox'
      ? 'default'
      : profileName(field(form, 'profile'));
  const target = field(form, 'target') as keyof typeof destinations;
  if (!Object.hasOwn(destinations, target))
    throw new InputError('Invalid target');
  const policy = destinations[target];
  const selected = [...new Set(form.getAll('connector').map(String))];
  if (selected.some((c) => !connectors.includes(c)))
    throw new InputError('Unknown integration');
  let review = null;
  if (target === 'Cloud sandbox') {
    if (selected.length)
      throw new InputError('Cloud reviews cannot use gateway connectors.');
    const config = {
      ...(form.get('packages')
        ? { packages: field(form, 'packages', 768).split(/[\s,]+/) }
        : {}),
      ...(form.get('image') ? { image: field(form, 'image', 63) } : {}),
      ...(form.get('setup') ? { setup: field(form, 'setup', 4000) } : {}),
      privateRepo: form.get('privateRepo') === 'on',
      ...(form.get('privateRepo') === 'on' && form.get('githubProfile')
        ? { githubProfile: field(form, 'githubProfile', 31) }
        : {}),
      repository: field(form, 'repository'),
      ref: field(form, 'ref', 160),
      model: field(form, 'model'),
      effort: field(form, 'effort'),
    };
    validateCloud(profile, config);
    review = JSON.stringify(config);
  }
  if (policy.egress === 'Deny by default' && profile !== 'gateway')
    throw new InputError('Isolated environments require the gateway profile.');
  await environmentInsert(
    db,
    { name, target, profile, review, selected },
    crypto.randomUUID()
  ).run();
}

export function validateCloud(profile: string, config: ReviewConfig) {
  if (
    profileName(profile) === 'gateway' ||
    profile.includes('-') ||
    !validReview(config)
  )
    throw new InputError(
      'Check the subscription alias, GitHub owner/repository, ref, image, Debian package names, setup, model and effort.'
    );
}

export function environmentInsert(
  db: D1Database,
  input: {
    name: string;
    target: keyof typeof destinations;
    profile: string;
    review: string | null;
    selected: string[];
  },
  id: string,
  run?: string
) {
  const { name, target, profile, review, selected } = input;
  const policy = destinations[target];
  const egress =
    review && JSON.parse(review).packages?.length
      ? 'Debian packages, GitHub and Anthropic HTTPS'
      : policy.egress;
  return db
    .prepare(
      `INSERT INTO environments(id,name,revision,target,profile,isolation,ingress,egress,connectors,created,review)
 SELECT ?,?,coalesce((SELECT max(revision) FROM environments WHERE name=?),0)+1,?,?,?,?,?,?,?,?
 WHERE ? IS NULL OR EXISTS (SELECT 1 FROM environment_runs WHERE id=? AND receipt IS NOT NULL AND failure IS NULL AND environment IS NULL)`
    )
    .bind(
      id,
      name,
      name,
      target,
      profile,
      policy.isolation,
      policy.ingress,
      egress,
      JSON.stringify(selected),
      Date.now(),
      review,
      run ?? null,
      run ?? null
    );
}

export const operations = {
  'brain.search': { provider: 'Brain', method: 'POST', path: '/mcp' },
  'jira.issue': { provider: 'Jira', method: 'GET', path: '/rest/api/3/issue/' },
  'github.release': { provider: 'GitHub', method: 'GET', path: '/repos/' },
  'elevenlabs.voices': {
    provider: 'ElevenLabs',
    method: 'GET',
    path: '/v2/voices',
  },
} as const;
export type ConnectorConfig = { origin: string; bearer: string };
export type Gateway = Partial<Record<string, ConnectorConfig>>;
export async function gatewayCall(
  db: D1Database,
  device: string,
  message: string,
  tool: string,
  argument: string,
  config: Gateway,
  send: typeof fetch = fetch
) {
  if (!Object.hasOwn(operations, tool))
    throw new InputError('Unknown operation');
  const op = operations[tool as keyof typeof operations];
  const e = await db
    .prepare(
      `SELECT e.* FROM turns j JOIN messages m ON m.id=j.message JOIN threads t ON t.id=m.thread_id
 JOIN controllers c ON c.id=j.controller JOIN environments e ON e.id=t.environment_id
 WHERE j.message=? AND j.controller=? AND c.revoked IS NULL AND j.state='claimed' AND j.stop_requested IS NULL AND e.revoked IS NULL`
    )
    .bind(message, device)
    .first<Environment>();
  if (!e) throw new InputError('Unassigned request');
  const id = crypto.randomUUID();
  const binding = config[op.provider];
  const allowed = JSON.parse(e.connectors).includes(op.provider);
  await db
    .prepare(
      'INSERT INTO request_log(id,cause,environment,tool,target,started,outcome) VALUES(?,?,?,?,?,?,?)'
    )
    .bind(
      id,
      message,
      e.id,
      tool,
      op.provider,
      Date.now(),
      allowed ? (binding ? 'started' : 'unconfigured') : 'denied'
    )
    .run();
  if (!allowed || !binding) throw new InputError('Connector not available');
  const base = new URL(binding.origin);
  if (
    base.protocol !== 'https:' ||
    base.origin !== binding.origin ||
    !binding.bearer
  )
    throw new InputError('Invalid connector');
  let path: string = op.path;
  let body: string | undefined;
  if (tool === 'jira.issue') {
    if (!/^[A-Z][A-Z0-9_]{0,25}-\d{1,10}$/.test(argument))
      throw new InputError('Invalid issue');
    path += argument + '?fields=summary,status';
  } else if (tool === 'github.release') {
    if (!/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/.test(argument))
      throw new InputError('Invalid repository');
    path += argument + '/releases/latest';
  } else if (tool === 'brain.search') {
    body = JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name: 'search', arguments: { query: argument.slice(0, 200) } },
    });
  }
  let outcome = 'failed';
  try {
    const res = await send(new URL(path, base), {
      method: op.method,
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + binding.bearer,
        Accept: 'application/json',
        'content-type': 'application/json',
      },
      body,
      signal: AbortSignal.timeout(10000),
    });
    outcome = 'HTTP ' + res.status;
    if (!res.ok || !res.body) throw new InputError('Provider request failed');
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let data = '',
      size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 262144) throw new InputError('Response too large');
        data += decoder.decode(value, { stream: true });
      }
    } finally {
      await reader.cancel();
    }
    const text = data + decoder.decode();
    if (text.includes(binding.bearer))
      throw new InputError('Provider returned an unsafe response');
    return { id, result: JSON.parse(text) };
  } finally {
    await db
      .prepare('UPDATE request_log SET finished=?,outcome=? WHERE id=?')
      .bind(Date.now(), outcome, id)
      .run();
  }
}
