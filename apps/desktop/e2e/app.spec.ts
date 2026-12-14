import { expect, test, type Page } from '@playwright/test';
import type { Thread } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

let h: Harness;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  ({ page } = await h.openApp());
});
test.afterEach(() => h.close());

const message = () => page.getByLabel('Message', { exact: true });
const say = async (text: string, key = 'Enter') => {
  await message().fill(text);
  await message().press(key);
};
const start = async (text: string) => {
  await page.getByRole('button', { name: 'New thread' }).click();
  await say(text);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    text.split('\n')[0]!
  );
};
const row = (title: string) =>
  page.getByRole('navigation').getByRole('listitem').filter({ hasText: title });
const menu = async (title: string, item: string) => {
  await row(title).hover();
  await row(title).getByLabel(`Actions for ${title}`).click();
  await page.getByRole('menuitem', { name: item }).click();
};

test('starts a thread and shows what the agent does', async () => {
  await start(
    'Look around\nthink about it\n| a | b |\n|---|---|\nhelper Read the notes'
  );
  await expect(
    page.getByRole('paragraph').filter({ hasText: /^Look around$/ })
  ).toBeVisible();
  await expect(page.getByText('Reasoning')).toBeVisible();
  await page.getByText('Reasoning').click();
  await expect(page.getByText('about it', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Open Full View' }).click();
  const helper = page.getByRole('dialog');
  await expect(helper.getByText('Helper result.')).toBeVisible();
  await expect(helper.getByText(/Read: notes.md/)).toBeVisible();
});

test('asks for approval, with the tool and its input', async () => {
  await page.getByLabel('Permission').click();
  await page.getByRole('option', { name: 'Ask first' }).click();
  await start('run make build\nrun make clean');
  const panel = page.getByRole('region', { name: 'Approval panel' });
  await expect(panel).toContainText('make build');
  await expect(row('run make build').getByLabel('Needs you')).toBeVisible();
  await panel.getByRole('button', { name: 'Approve' }).click();
  await expect(panel).toContainText('make clean');
  await panel.getByRole('button', { name: 'Decline' }).click();
  await expect(panel).toBeHidden();
  await expect(page.getByText('Approved: Run a command')).toBeVisible();
  await expect(page.getByText('Declined: Run a command')).toBeVisible();
  await page.getByRole('button', { name: /Bash: make build/ }).click();
  await expect(page.getByRole('dialog')).toContainText('ran make build');
});

test('answers a question', async () => {
  await start('ask What to drink?\nask And then?');
  await page.getByRole('button', { name: /Tea/ }).click();
  await page.getByRole('button', { name: 'Answer' }).click();
  await expect(page.getByText('You chose Tea.')).toBeVisible();
  await page.getByPlaceholder('Or write your own answer').fill('Coffee');
  await page.getByRole('button', { name: 'Answer' }).click();
  await expect(page.getByText('You chose Coffee.')).toBeVisible();
});

test('queues, steers and stops', async () => {
  await start('wait 3000\nfirst done');
  await say('second message');
  await expect(page.getByText('Queued: second message')).toBeVisible();
  await say('look left', 'Meta+Enter');
  await expect(page.getByText('steered')).toBeVisible();
  await expect(page.getByText('Steered: look left')).toBeVisible();
  await expect(page.getByText('second message')).toHaveCount(2);
  await say('wait 60000');
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByLabel('Send')).toBeVisible();
  await say('back again');
  await expect(page.getByText('back again')).toHaveCount(2);
});

test('keeps drafts and choices, lists commands', async () => {
  await page.getByLabel('Model').click();
  await page.getByRole('option', { name: 'Large' }).click();
  await start('hello');
  await message().fill('half a thou');
  await page.getByRole('button', { name: 'New thread' }).click();
  await expect(message()).toHaveValue('');
  await expect(page.getByLabel('Model')).toHaveText('Large');
  await row('hello').getByRole('button').first().click();
  await expect(message()).toHaveValue('half a thou');
  await message().fill('/gr');
  await expect(page.getByRole('option', { name: '/greet' })).toBeVisible();
  await message().press('Enter');
  await expect(message()).toHaveValue('/greet ');
});

test('attaches an image', async () => {
  await start('hello');
  await page.locator('input[type=file]').setInputFiles({
    name: 'dot.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    ),
  });
  await expect(page.getByAltText('dot.png')).toBeVisible();
  await say('what is this');
  await expect(page.getByText('I see 1 image(s).')).toBeVisible();
  await expect(page.getByAltText('dot.png')).toBeVisible();
});

test('renames, pins, archives and deletes', async () => {
  await start('one');
  await start('two');
  await menu('one', 'Rename');
  await page.getByLabel('Title').fill('uno');
  await page.getByRole('button', { name: 'Save' }).click();
  await menu('uno', 'Pin');
  await expect(
    page.getByRole('navigation').getByRole('listitem').first()
  ).toContainText('uno');
  await menu('two', 'Archive');
  await expect(row('two')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show archived (1)' }).click();
  await expect(row('two')).toBeVisible();
  await menu('uno', 'Delete');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Delete' })
    .click();
  await expect(row('uno')).toHaveCount(0);
});

test('goes on after the service restarts and after the app closes', async () => {
  await start('wait 60000');
  await h.stopService();
  await expect(page.getByText('The service is not running.')).toBeVisible();
  await h.startService();
  await expect(
    page.getByText('The service restarted while this was running.')
  ).toBeVisible({ timeout: 20_000 });
  await expect(row('wait 60000').getByLabel('Failed')).toBeVisible();
  await say('wait 2000\nfinished meanwhile');
  await h.closeApp();
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  const { threads } = await h.call<{ threads: Thread[] }>('GET', 'threads');
  expect(threads[0]).toMatchObject({ status: 'idle', unread: true });
  ({ page } = await h.openApp());
  await expect(page.getByText('finished meanwhile').last()).toBeVisible();
});

test('follows new output until you scroll up', async () => {
  await start(Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\n'));
  const list = page.locator('section .overflow-y-auto').first();
  const distance = () =>
    list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  await expect(page.getByText('line 59').last()).toBeVisible({
    timeout: 20_000,
  });
  await expect.poll(distance).toBeLessThan(5);
  await list.hover();
  await page.mouse.wheel(0, -600);
  await expect.poll(distance).toBeGreaterThan(300);
  await message().fill('more');
  const before = await distance();
  await h.call(
    'POST',
    `threads/${(await h.call<{ threads: Thread[] }>('GET', 'threads')).threads[0]!.id}/messages`,
    { text: 'from elsewhere' }
  );
  await expect.poll(distance).toBeGreaterThan(before);
});
