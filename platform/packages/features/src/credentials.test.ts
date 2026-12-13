import { test, expect } from 'bun:test';
import { testDb } from './test-db';
import {
  changeCredential,
  listCredentials,
  expiryStatus,
  resolveCredentials,
  slots,
} from './credentials';
import { bindingPrefix } from './credential-ref';
import { inventory, readBinding } from '../../../compute/credentials';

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
  const ref = (await resolveCredentials(db, 'owner', 'default')).claude!;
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
  expect((await resolveCredentials(db, 'owner', 'default')).claude).toBeNull();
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
  await change({ ...link, provider: 'github', slot: 'AK_OWNER_GITHUB_READ' });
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
    (await resolveCredentials(db, 'owner', 'default', 'default')).github?.slot
  ).toBe(right.slot);
  await expect(
    change({ action: 'remove', id: left.id, version: 1 })
  ).rejects.toThrow();
  raw.exec("UPDATE user_credentials SET expires_at=1 WHERE provider='claude'");
  expect((await resolveCredentials(db, 'owner', 'default')).claude).toBeNull();
  await expect(
    change({ action: 'expiry', id: left.id, version: 2, expiresAt: expiry })
  ).rejects.toThrow();
  await change({ action: 'rotate', ...left, slot: link.slot, version: 2 });
  expect(
    (await resolveCredentials(db, 'owner', 'default')).claude?.version
  ).toBe(3);
  expect(expiryStatus(100, 100)).toBe('Expired');
  expect(expiryStatus(100 + 7 * 86400000, 100)).toBe('Expiring soon');
  expect(expiryStatus(101 + 7 * 86400000, 100)).toBe('Active');
  raw.close();
});
