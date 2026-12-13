import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { isOwner, normalizeEmail } from './owner';

test('only the verified owner can open the console', () => {
  expect(isOwner(undefined)).toBe(false);
  expect(isOwner({ id: 'owner', emailVerified: false })).toBe(false);
  expect(isOwner({ id: 'other', emailVerified: true })).toBe(false);
  expect(isOwner({ id: 'owner', emailVerified: true })).toBe(true);
  expect(normalizeEmail('  Owner@EXAMPLE.test ')).toBe('owner@example.test');
  expect(normalizeEmail(null)).toBe('');
});

test('D1 schema prevents a second owner or identity replacement', async () => {
  const db = new Database(':memory:');
  db.exec(
    await Bun.file(
      new URL('../migrations/0001_owner.sql', import.meta.url)
    ).text()
  );
  const insert = db.prepare(
    "INSERT INTO user(id,name,email) VALUES (?, 'Owner',?)"
  );
  insert.run('owner', 'owner@example.test');
  expect(() => insert.run('second', 'second@example.test')).toThrow();
  expect(() => db.exec("UPDATE user SET email='other@example.test'")).toThrow();
  db.close();
});
