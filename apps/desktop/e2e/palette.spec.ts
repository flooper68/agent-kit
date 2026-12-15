import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Thread } from '@agent-kit/protocol';
import { addMachine, Harness } from './harness.ts';

// One field that finds commands, threads and messages.

let mac: Harness;
let page: Page;

test.beforeEach(async () => {
  mac = new Harness('studio-mac');
  await mac.startService();
  ({ page } = await mac.openApp());
});
test.afterEach(() => mac.close());

const field = () => page.getByRole('combobox', { name: 'Search' });
const options = () => page.getByRole('option');
const marked = () => page.getByRole('option', { selected: true });
const groups = () => page.getByRole('listbox').locator('h3');
const side = () => page.getByRole('navigation');

const start = async (h: Harness, title: string, text: string) => {
  const folder = join(h.folder, 'parser');
  mkdirSync(folder, { recursive: true });
  return h.call<Thread>('POST', 'threads', {
    agent: 'fake',
    title,
    folder,
    message: { text },
  });
};
const openThread = async (title: string) => {
  await side()
    .getByRole('button', { name: new RegExp(`^${title}`) })
    .first()
    .click();
  await expect(page.getByRole('log')).toBeVisible();
};

test('offers what is next before anything is typed', async () => {
  await start(mac, 'Plan the release', 'done');
  await expect(side().getByText('Plan the release')).toBeVisible();
  await side().getByRole('button', { name: 'Search' }).click();
  await expect(groups()).toHaveText(['Quick actions', 'Threads']);
  await expect(options().first()).toHaveText(/New thread/);
  // Nothing waits, so there is no next thread that needs you.
  await expect(options().filter({ hasText: 'needs you' })).toHaveCount(0);
  await expect(marked()).toHaveText(/New thread/);
  await page.keyboard.press('Escape');

  await start(mac, 'Compare the date libraries', 'ask');
  await expect(side().getByText('Compare the date libraries')).toBeVisible();
  await side().getByRole('button', { name: 'Search' }).click();
  await expect(options().nth(1)).toHaveText(/Next thread that needs you/);
  // The one that waits comes first among the threads.
  await expect(
    page.getByRole('option', { name: /Compare the date libraries/ })
  ).toBeVisible();
  await expect(options().nth(3)).toHaveText(/Compare the date libraries/);
  await page.keyboard.press('ArrowDown');
  await expect(marked()).toHaveText(/Next thread that needs you/);
  await page.keyboard.press('Enter');
  await expect(field()).toBeHidden();
  await expect(page.getByRole('log')).toBeVisible();
  await expect(
    page.getByText('Compare the date libraries').first()
  ).toBeVisible();
});

test('finds commands, threads and messages, and Tab narrows', async () => {
  await start(mac, 'Rename the config keys', 'done');
  await start(mac, 'Fix the parser', 'I would not rename the option now.');
  await openThread('Fix the parser');
  await mac.menu('Search…');
  await field().fill('rename');
  await expect(groups()).toHaveText(['Commands', 'Threads', 'Messages']);
  // The commands of the open thread say which thread they are for.
  await expect(options().first()).toHaveText(/Rename….*Fix the parser/);
  await expect(marked()).toHaveText(/Rename…/);

  for (const [tab, seen] of [
    ['Threads', ['Threads']],
    ['Messages', ['Messages']],
    ['Commands', ['Commands']],
    ['All', ['Commands', 'Threads', 'Messages']],
  ] as const) {
    await page.keyboard.press('Tab');
    await expect(page.getByRole('tab', { name: tab })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(groups()).toHaveText([...seen]);
    // The words stay.
    await expect(field()).toHaveValue('rename');
    await expect(field()).toBeFocused();
  }
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('tab', { name: 'Commands' })).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await page.keyboard.press('Tab');

  await field().fill('qqqzz');
  await expect(page.getByText('Nothing found.')).toBeVisible();

  // A command does what the menu does.
  await field().fill('pin');
  await expect(marked()).toHaveText(/^Pin/);
  await page.keyboard.press('Enter');
  await expect(field()).toBeHidden();
  await expect
    .poll(async () => {
      const threads = (await mac.call<{ threads: Thread[] }>('GET', 'threads'))
        .threads;
      return threads.find((t) => t.title === 'Fix the parser')?.pinned;
    })
    .toBe(true);
});

test('never marks first what ends something', async () => {
  await start(mac, 'Watch the tests', 'wait 600000');
  await openThread('Watch the tests');
  await expect(
    page.getByRole('button', { name: /^Stop/ }).last()
  ).toBeVisible();
  await mac.menu('Search…');
  await field().fill('stop');
  await expect(options().first()).toHaveText(/Stop.*Watch the tests/);
  await expect(marked()).toHaveCount(0);
  await page.keyboard.press('Enter');
  // Nothing ran: the field is still open and the thread works on.
  await expect(field()).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(marked()).toHaveText(/Stop/);
  await page.keyboard.press('Escape');
  const threads = (await mac.call<{ threads: Thread[] }>('GET', 'threads'))
    .threads;
  expect(threads.find((t) => t.title === 'Watch the tests')?.status).toBe(
    'working'
  );
});

test('gives the focus back and keeps the words', async () => {
  await start(mac, 'Fix the parser', 'done');
  await openThread('Fix the parser');
  const message = page.getByRole('textbox', { name: 'Message' });
  await message.click();
  await mac.menu('Search…');
  await expect(field()).toBeFocused();
  await page.keyboard.type('parser');
  await page.keyboard.press('Escape');
  await expect(field()).toBeHidden();
  await expect(message).toBeFocused();
  await mac.menu('Search…');
  await expect(field()).toHaveValue('parser');
  // Selected, so that new words replace them.
  expect(
    await field().evaluate(
      (f: HTMLInputElement) => f.selectionEnd! - f.selectionStart!
    )
  ).toBe('parser'.length);
});

test('says which machine searched only titles', async () => {
  const linux = new Harness('linux-box');
  await linux.startService();
  try {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await addMachine(page, linux, false);
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Close' })
      .click();
    await start(linux, 'Tidy the import script', 'Tidy it now.');
    await expect(side().getByText('Tidy the import script')).toBeVisible();
    await linux.stopService();
    await mac.menu('Search…');
    await field().fill('tidy');
    await expect(
      page.getByText('linux-box is offline, titles only')
    ).toBeVisible();
    await expect(groups()).toHaveText(['Threads']);
  } finally {
    await linux.close();
  }
});

test('says when a machine found more threads than it gave', async () => {
  await start(mac, 'Look at the parser', 'Look at the parser now.');
  await expect(side().getByText('Look at the parser')).toBeVisible();
  // As a service answers when more than 50 threads have the words.
  await page.route(/\/search\?/, async (route) => {
    const response = await route.fetch();
    const json = (await response.json()) as object;
    await route.fulfill({ response, json: { ...json, more: true } });
  });
  await mac.menu('Search…');
  await field().fill('parser');
  await expect(
    page.getByText(
      'More threads on studio-mac have these words than are shown. More words find them.'
    )
  ).toBeVisible();
  await page.unroute(/\/search\?/);
  await field().fill('parse');
  await expect(page.getByText(/More threads on/)).toHaveCount(0);
});
