import { test, expect } from 'bun:test';
import { testDb } from './test-db';
import {
  changeCredential,
  agentSetup,
  listCredentials,
  expiryStatus,
  resolveCredentials,
  slots,
} from './credentials';
import { bindingPrefix } from './credential-ref';
import {
  inventory,
  readBinding,
  validProviderValue,
} from '../../../compute/credentials';

const expiry = '2099-01-02T03:04:00Z';
async function fixture() {
  const { db, raw } = await testDb();
  // Simulate a second identity only in this isolated DB.
  raw.exec(
    "DROP TRIGGER only_owner; INSERT INTO user(id,name,email) VALUES('owner','Test','test@example.test'),('other','Other','other@example.test')"
  );
  const bindings = {
    AK_OWNER_CLAUDE_ONE: { get: async () => 'synthetic-only' },
    AK_OWNER_CLAUDE_TWO: { get: async () => 'second' },
    AK_OWNER_GITHUB_READ: { get: async () => 'repo' },
    AK_OWNER_GITHUB_NEXT: { get: async () => 'next' },
    [bindingPrefix('other', 'claude') + 'ONE']: { get: async () => 'other' },
    BETTER_AUTH_SECRET: 'never-listed',
  };
  const env = {
    DB: db,
    COMPUTE: {
      fetch: async (_: string, init: RequestInit) =>
        Response.json({
          bindings: inventory(bindings, JSON.parse(String(init.body)).user),
        }),
    } as unknown as Fetcher,
  };
  const change = (
    input: Parameters<typeof changeCredential>[2],
    user = 'owner'
  ) => changeCredential(env, user, input);
  return { raw, db, bindings, change, env };
}
const link = {
  action: 'link',
  provider: 'claude',
  slot: 'AK_OWNER_CLAUDE_ONE',
  alias: 'default',
  expiresAt: expiry,
} as const;

test('only a matching user and provider can link, resolve, rotate or remove a binding', async () => {
  const { env, raw, db, bindings, change } = await fixture();
  expect(await slots(env, 'owner')).toHaveLength(4);
  expect(JSON.stringify(await slots(env, 'owner'))).not.toContain(
    'synthetic-only'
  );
  await expect(change(link, 'other')).rejects.toThrow('available binding');
  await expect(change({ ...link, provider: 'github' })).rejects.toThrow();
  await expect(
    change({ ...link, slot: 'BETTER_AUTH_SECRET' })
  ).rejects.toThrow();
  await change(link);
  await change(
    { ...link, slot: bindingPrefix('other', 'claude') + 'ONE' },
    'other'
  );
  const [row] = await listCredentials(db, 'owner');
  const ref = (await resolveCredentials(db, 'owner', 'chat', 'default'))
    .claude!;
  expect(await readBinding(bindings, 'claude', ref)).toBe('synthetic-only');
  expect(await readBinding(bindings, 'github', ref)).toBeUndefined();
  expect(
    await readBinding(bindings, 'claude', { ...ref, user: 'other' })
  ).toBeUndefined();
  expect(
    await readBinding(bindings, 'claude', { ...ref, expires: Date.now() })
  ).toBeUndefined();
  expect(
    await readBinding(
      {
        AK_OWNER_CLAUDE_ONE: {
          get: async () => {
            throw Error('missing');
          },
        },
      },
      'claude',
      ref
    )
  ).toBeUndefined();
  await expect(
    change({ action: 'remove', id: row!.id, version: 1 }, 'other')
  ).rejects.toThrow();
  await expect(
    change(
      {
        action: 'rotate',
        id: row!.id,
        version: 1,
        slot: 'AK_OWNER_CLAUDE_TWO',
        expiresAt: expiry,
      },
      'other'
    )
  ).rejects.toThrow();
  await change({ action: 'remove_all', confirm: 'REMOVE ALL' });
  expect(await listCredentials(db, 'owner')).toHaveLength(0);
  expect(await listCredentials(db, 'other')).toHaveLength(1);
  expect(
    (await resolveCredentials(db, 'owner', 'chat', 'default')).claude
  ).toBeNull();
  expect(
    JSON.stringify(raw.query('SELECT * FROM audit_log').all())
  ).not.toContain('synthetic-only');
  raw.close();
});

test('UTC expiration is enforced and a stale or incomplete bulk rotation cannot change any account', async () => {
  const { change, db, raw } = await fixture();
  for (const bad of [
    '2020-01-01T00:00Z',
    '2099-02-29T00:00Z',
    'invalid',
    '2099-01-01T00:00',
  ])
    await expect(change({ ...link, expiresAt: bad })).rejects.toThrow();
  await change(link);
  raw.exec(
    `INSERT INTO environments(id,name,revision,target,profile,isolation,ingress,egress,connectors,created,review) VALUES('private','test',1,'Cloud sandbox','default','','','','[]',1,'{"privateRepo":true}')`
  );
  await change({
    ...link,
    environment: 'private',
    provider: 'github',
    slot: 'AK_OWNER_GITHUB_READ',
  });
  const [a, b] = await listCredentials(db, 'owner');
  const left = {
    id: a!.id,
    version: 1,
    slot: 'AK_OWNER_CLAUDE_TWO',
    expiresAt: expiry,
  };
  const right = {
    id: b!.id,
    version: 1,
    slot: 'AK_OWNER_GITHUB_NEXT',
    expiresAt: expiry,
  };
  await expect(
    change({ action: 'rotate_all', replacements: [left] })
  ).rejects.toThrow();
  await expect(
    change({
      action: 'rotate_all',
      replacements: [left, { ...right, version: 10 }],
    })
  ).rejects.toThrow();
  expect(
    (await listCredentials(db, 'owner')).every((c) => c.version === 1)
  ).toBe(true);
  expect(
    await change({ action: 'rotate_all', replacements: [left, right] })
  ).toEqual({ rotated: 2 });
  expect(
    (await resolveCredentials(db, 'owner', 'private', 'default', 'default'))
      .github?.slot
  ).toBe(right.slot);
  await expect(
    change({ action: 'remove', id: left.id, version: 1 })
  ).rejects.toThrow();
  raw.exec("UPDATE user_credentials SET expires_at=1 WHERE provider='claude'");
  expect(
    (await resolveCredentials(db, 'owner', 'chat', 'default')).claude
  ).toBeNull();
  await expect(
    change({ action: 'expiry', id: left.id, version: 2, expiresAt: expiry })
  ).rejects.toThrow();
  await change({ action: 'rotate', ...left, slot: link.slot, version: 2 });
  expect(
    (await resolveCredentials(db, 'owner', 'chat', 'default')).claude?.version
  ).toBe(3);
  expect(expiryStatus(100, 100)).toBe('Expired');
  expect(expiryStatus(100 + 7 * 86400000, 100)).toBe('Expiring soon');
  expect(expiryStatus(101 + 7 * 86400000, 100)).toBe('Active');
  raw.close();
});

test('provider accounts work across Chat and reviews while GitHub bindings belong to just one revision', async () => {
  const { env, db, raw, change } = await fixture();
  raw.exec(`INSERT INTO environments(id,name,revision,target,profile,isolation,ingress,egress,connectors,created,review) VALUES
 ('first','repo',1,'Cloud sandbox','old','','','','[]',1,'{"privateRepo":true}'),
 ('copy','repo',2,'Cloud sandbox','old','','','','[]',2,'{"privateRepo":true}')`);
  const github = {
    ...link,
    environment: 'first',
    provider: 'github' as const,
    slot: 'AK_OWNER_GITHUB_READ',
  };
  await expect(change({ ...link, environment: 'first' })).rejects.toThrow(
    'independent'
  );
  await change(link);
  await change(github);
  expect(
    (await resolveCredentials(db, 'owner', 'chat', 'default', 'default')).github
  ).toBeNull();
  const first = await resolveCredentials(
    db,
    'owner',
    'first',
    'default',
    'default'
  );
  const copy = await resolveCredentials(
    db,
    'owner',
    'copy',
    'default',
    'default'
  );
  expect(first.github?.environment).toBe('first');
  expect(copy.claude).toEqual(first.claude);
  expect(copy.github).toBeNull();
  expect((await agentSetup(env, 'owner', 'copy')).state).toBe('github');
  await change({
    action: 'rotate',
    id: first.github!.id,
    slot: 'AK_OWNER_GITHUB_NEXT',
    version: 1,
    expiresAt: expiry,
  });
  await expect(change({ ...github, environment: 'copy' })).rejects.toThrow(
    'another environment'
  );
  await change({
    action: 'remove_all',
    provider: 'github',
    confirm: 'REMOVE ALL',
  });
  await expect(
    change({ ...github, environment: 'copy', slot: 'AK_OWNER_GITHUB_NEXT' })
  ).rejects.toThrow('another environment');
  expect((await listCredentials(db, 'owner')).map((c) => c.provider)).toEqual([
    'claude',
  ]);
  raw.close();
});
test('setup differentiates missing, unlinked, expired and usable provider accounts without a model', async () => {
  const { db, env, raw, change, bindings } = await fixture();
  expect((await agentSetup(env, 'owner', 'chat')).state).toBe('unlinked');
  await change(link);
  const fetch = env.COMPUTE.fetch;
  env.COMPUTE.fetch = async (url, init) =>
    String(url).includes('/ready/')
      ? Response.json({ configured: true, chat: true, scoped: true })
      : fetch(url, init);
  expect((await agentSetup(env, 'owner', 'chat')).state).toBe('ready');
  Object.assign(bindings, { AK_OWNER_ANTHROPIC_ONE: 'fixture' });
  const [row] = await listCredentials(db, 'owner');
  await expect(
    change({
      action: 'rotate',
      id: row!.id,
      version: 1,
      slot: 'AK_OWNER_ANTHROPIC_ONE',
      expiresAt: expiry,
    })
  ).rejects.toThrow('billing method');
  Reflect.deleteProperty(bindings, 'AK_OWNER_CLAUDE_ONE');
  expect((await agentSetup(env, 'owner', 'chat')).state).toBe(
    'missing_binding'
  );
  raw.exec('UPDATE user_credentials SET expires_at=1');
  expect((await agentSetup(env, 'owner', 'chat')).state).toBe('expired');
  raw.close();
});

test('provider readiness catches pasted assignments and wrapped values before launch', async () => {
  const { env, raw, change } = await fixture();
  expect(validProviderValue('synthetic-value')).toBe(true);
  for (const value of [
    '',
    'fake\nvalue',
    '"example"',
    'CLAUDE_CODE_OAUTH_TOKEN=fixture',
    'ANTHROPIC_API_KEY=fixture',
    'example value',
  ])
    expect(validProviderValue(value)).toBe(false);
  await change(link);
  const fetch = env.COMPUTE.fetch;
  env.COMPUTE.fetch = async (url, init) =>
    String(url).includes('/ready/')
      ? Response.json({ failure: 'credential_format' })
      : fetch(url, init);
  expect(await agentSetup(env, 'owner', 'chat')).toMatchObject({
    configured: false,
    state: 'invalid_format',
  });
  raw.close();
});

test('only an isolated subscription can span terminal lines', async () => {
  const { env, db, raw, change } = await fixture();
  await change(link);
  const ref = (await resolveCredentials(db, 'owner', 'chat', 'default'))
    .claude!;
  const sample = 'sk-ant-oat01-fictional_test-only';
  const read = (value: string, slot = ref.slot) =>
    readBinding({ [slot]: value }, 'claude', { ...ref, slot });
  const wrapped = 'sk-ant-oat01-fictional_\r\n  test-only\n';
  expect(await read(wrapped)).toBe(sample);
  expect(await read('sk-ant-oat01-fictional_  test-only')).toBe(sample);
  expect(await read(sample)).toBe(sample);
  for (const invalid of [
    'prefix\n' + sample,
    sample + '\n' + sample,
    'CLAUDE_CODE_OAUTH_TOKEN=' + wrapped,
    sample + '\n\nmore',
    sample + '\nextra text',
    'other\ntoken',
  ]) {
    expect(validProviderValue((await read(invalid))!)).toBe(false);
  }
  expect(
    validProviderValue((await read(wrapped, 'AK_OWNER_ANTHROPIC_TEST'))!)
  ).toBe(false);
  expect(await slots(env, 'owner')).toHaveLength(4);
  raw.close();
});
