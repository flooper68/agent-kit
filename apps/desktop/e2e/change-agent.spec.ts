import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Harness } from './harness.ts';

// Another agent goes on with a thread from its next message, with what was
// said. The stand-ins say how many earlier messages they read.

let h: Harness;
let page: Page;

test.beforeEach(async () => {
  h = new Harness('test-mac', 'all');
  await h.startService();
  ({ page } = await h.openApp());
});
test.afterEach(() => h.close());

const message = () => page.getByRole('textbox', { name: 'Message' });
const log = () => page.getByRole('log');
const picker = () => page.getByRole('button', { name: 'Model', exact: true });
const panel = () => page.getByRole('dialog', { name: 'Model and effort' });
const agent = async () =>
  (await h.call<{ threads: { agent: string }[] }>('GET', 'threads')).threads[0]!
    .agent;
const send = async (text: string) => {
  await message().fill(text);
  await message().press('Enter');
};
const choose = async (name: string, model: string) => {
  await picker().click();
  await panel().getByRole('button', { name, exact: true }).click();
  await panel().getByRole('radio', { name: model }).click();
  await page.keyboard.press('Escape');
};

test('goes on with another agent from the next message, and back', async () => {
  const folder = join(h.folder, 'parser');
  mkdirSync(folder, { recursive: true });
  await h.call('POST', 'threads', {
    agent: 'claude',
    title: 'Fix the parser',
    folder,
    permission: 'full',
    message: { text: 'The loop ends early.' },
  });
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Fix the parser/ })
    .first()
    .click();
  await expect(log().getByText('The loop ends early.')).toHaveCount(2);

  await picker().click();
  await panel().getByRole('button', { name: 'Codex', exact: true }).click();
  await expect(panel()).toContainText(
    'Codex gets the messages of this thread, not Claude’s thoughts and commands.'
  );
  await panel().getByRole('radio', { name: 'Small' }).click();
  await page.keyboard.press('Escape');
  // Nothing changed yet, and it can be taken back.
  expect(await agent()).toBe('claude');
  await expect(picker()).toContainText('Small');

  await send('Go on.');
  await expect(
    log().getByText(
      "Codex works here now. It got all messages, without Claude's thoughts and commands."
    )
  ).toBeVisible();
  await expect(log().getByText('Read 2 earlier.')).toBeVisible();
  expect(await agent()).toBe('codex');

  await choose('Claude', 'Default model');
  await send('Back.');
  await expect(
    log().getByText(
      'Claude works here again. It got the 2 messages since then.'
    )
  ).toBeVisible();
  expect(await agent()).toBe('claude');

  // While it works, another agent cannot take over.
  await send('wait 600000');
  await expect(
    page.getByRole('button', { name: 'Stop', exact: true })
  ).toBeVisible();
  await picker().click();
  await panel().getByRole('button', { name: 'Codex', exact: true }).click();
  await expect(panel()).toContainText(
    'Claude works here now. Stop it first, then Codex can go on.'
  );
  await expect(
    panel().getByRole('radiogroup', { name: 'Models' }).getByRole('radio')
  ).toHaveCount(0);
});
