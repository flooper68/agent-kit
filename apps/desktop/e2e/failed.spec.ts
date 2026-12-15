import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { Thread } from '@agent-kit/protocol';
import { Harness, COMPUTER } from './harness.ts';

// Data that cannot be drawn takes only its own place in the window away.

const h = new Harness();
const ids: string[] = [];
let page: Page;

/** Changes the data of the service, as a fault in it or in an agent would. */
const change = async (query: string, ...args: string[]) => {
  await h.stopService();
  const db = new DatabaseSync(join(h.folder, 'home', 'agent-kit.db'));
  expect(db.prepare(query).run(...args).changes).toBe(1);
  db.close();
  await h.startService();
};
const content = (kind: string, key: string, value: string, id: string) =>
  change(
    `UPDATE items SET content = json_set(content, '$.${key}', json(?)) WHERE kind = '${kind}' AND thread_id = ?`,
    value,
    id
  );

test.beforeAll(async () => {
  await h.startService();
  for (const title of ['Build the parser', 'Write the notes']) {
    const { id } = await h.call<Thread>('POST', 'threads', {
      agent: 'fake',
      permission: 'full',
      folder: h.folder,
      title,
      message: { text: 'All of it is done.' },
    });
    ids.push(id);
    await expect
      .poll(async () => (await h.call<Thread>('GET', `threads/${id}`)).status)
      .toBe('idle');
  }
  await content('user', 'attachments', 'null', ids[0]!);
  ({ page } = await h.openApp());
});
test.afterAll(() => h.close());

const log = () => page.getByRole('log');
const reply = () =>
  log().getByRole('paragraph').getByText('All of it is done.');
const open = (title: string) =>
  page
    .getByRole('button', { name: new RegExp(`^${title}`) })
    .first()
    .click();

test('a message that cannot be shown says so, the rest stays', async () => {
  await open('Build the parser');
  await expect(log().getByText('This could not be shown.')).toBeVisible();
  await expect(reply()).toBeVisible();
});

test('a thread that cannot be shown leaves the others', async () => {
  await content('text', 'text', 'null', ids[0]!);
  const failed = page.getByText('This thread could not be shown');
  await page.reload();
  await open('Build the parser');
  await expect(failed).toBeVisible();
  await open('Write the notes');
  await expect(failed).toBeHidden();
  await expect(reply()).toBeVisible();
});

test('a window that fails says so, and Reload brings it back', async () => {
  const title = (value: string) =>
    change(
      "UPDATE threads SET data = json_set(data, '$.title', json(?)) WHERE id = ?",
      value,
      ids[1]!
    );
  await title('{"no": "title"}');
  await page.reload();
  const failed = page.getByRole('alert');
  await expect(failed).toContainText('Something went wrong in this window');
  await failed.getByRole('button', { name: 'Copy report' }).click();
  await expect(failed.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    `This ${COMPUTER}`
  );
  await title('"Write the notes"');
  await failed.getByRole('button', { name: 'Reload' }).click();
  await open('Write the notes');
  await expect(reply()).toBeVisible();
});
