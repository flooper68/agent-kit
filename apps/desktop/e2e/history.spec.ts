import { expect, test, type Page } from '@playwright/test';
import { addMachine, Harness } from './harness.ts';
import {
  PRICES,
  antigravityAnswer,
  claudeAnswer,
  codexAnswer,
  codexThread,
} from './invented.ts';

// Tokens on the Usage page, from invented files.

const [own, other] = [
  new Harness('studio-mac', 'all'),
  new Harness('linux-box', 'all'),
];
let page: Page;
/** So many days ago, always at an hour that is over. */
const daysAgo = (days: number) => {
  const day = new Date();
  day.setHours(0, 0, 1, 0);
  day.setDate(day.getDate() - days);
  return day.getTime();
};

test.beforeAll(async () => {
  const first = claudeAnswer('a-1', daysAgo(0));
  // The same answer again, as in a session that was continued.
  own.history('claude', 'projects/x/a.jsonl', [first, first]);
  own.history('claude', 'projects/x/b.jsonl', [
    first,
    claudeAnswer('b-1', daysAgo(2), { model: 'claude-sonnet-5-5', size: 2 }),
  ]);
  own.history('claude', 'projects/x/c.jsonl', [
    claudeAnswer('c-1', daysAgo(40), { size: 10 }),
  ]);
  other.history('claude', 'projects/y/a.jsonl', [
    claudeAnswer('d-1', daysAgo(1), { size: 3 }),
  ]);
  other.history(
    'codex',
    'sessions/a.jsonl',
    codexThread('a', codexAnswer('e-1', daysAgo(1), { size: 4 }))
  );
  other.conversation(1, [antigravityAnswer('f-1', daysAgo(1), { size: 3 })]);
  const prices: Partial<typeof PRICES> = { ...PRICES };
  delete prices['openai/gpt-6.1-sol'];
  own.prices(prices);
  other.prices(prices);
  await Promise.all([own.startService(), other.startService()]);
  ({ page } = await own.openApp());
});
test.afterAll(() => Promise.all([own.close(), other.close()]));

const usage = () => page.getByRole('dialog', { name: 'Usage' });
const settings = () => page.getByRole('dialog', { name: 'Settings' });
const radio = (name: string) =>
  usage().getByRole('radio', { name, exact: true });
const total = (tokens: string) =>
  expect(
    usage()
      .getByTitle(/ tokens$/)
      .first()
  ).toHaveText(tokens);
const open = () =>
  page.getByRole('button', { name: 'Usage', exact: true }).click();
const close = () =>
  expect(async () => {
    await page.keyboard.press('Escape');
    await expect(usage()).toBeHidden({ timeout: 500 });
  }).toPass();

test('estimates the cost with the list of prices', async () => {
  await open();
  await expect(radio('Cost')).toBeChecked();
  // 0.03 + 1 + 0.768 + 0.45 for one, 0.018 + 0.6 + 0.512 + 0.27 for the other.
  await expect(usage()).toContainText(/Past 30 days\$3\.65/);
  await expect(usage()).toContainText('Estimate at API prices, not your bill');
  await expect(usage()).toContainText('Prices from a public list of');
  await expect(usage().getByRole('row')).toHaveText([
    /Model.*Cost/,
    /Opus 5\.5.*62%.*\$2\.25/,
    /Sonnet 5\.5.*38%.*\$1\.40/,
  ]);
});

test('counts every answer once, for the chosen time', async () => {
  await radio('Tokens').click();
  // 1,052,000 and twice as much.
  await total('3.2M');
  await expect(usage()).toContainText('tokens in 2 sessions');
  const models = usage().getByRole('table');
  await expect(models.getByRole('row')).toHaveText([
    /Model/,
    /Sonnet 5\.5.*67%.*2\.1M/,
    /Opus 5\.5.*33%.*1\.1M/,
  ]);
  await radio('Past 90 days').click();
  await total('14M');
  await expect(usage()).toContainText('Claude keeps only about 30 days');
  await usage().getByRole('button', { name: 'Do not show again' }).click();
  await expect(usage()).not.toContainText('Claude keeps only about 30 days');
  await radio('Past 7 days').click();
  await total('3.2M');
});

test('has the values of the chart for keys and in a table', async () => {
  const chart = usage().getByRole('group', { name: 'Tokens per day' });
  await chart.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(chart.getByRole('status')).toContainText('1.1M in all');
  await page.keyboard.press('ArrowLeft');
  await expect(chart.getByRole('status')).toContainText('0 in all');
  await radio('Day').click();
  await expect(usage().getByRole('row')).toHaveCount(8);
  await expect(usage().getByRole('row').nth(1)).toHaveText(/Today.*1\.1M/);
  await radio('Curves').click();
  await expect(chart.locator('svg')).toBeVisible();
  // All choices are still there the next time.
  await close();
  await open();
  await expect(radio('Tokens')).toBeChecked();
  await expect(radio('Past 7 days')).toBeChecked();
  await expect(radio('Curves')).toBeChecked();
});

test('adds the machines, and keeps the numbers of one that is away', async () => {
  await close();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await addMachine(page, other, false);
  await page.keyboard.press('Escape');
  await open();
  await total('9.4M');
  await expect(usage()).toContainText(
    'Only Claude says what it wrote to the cache.'
  );
  // Pressing a provider shows only that one, and again all.
  const codex = usage().getByRole('button', { name: /^Codex/ });
  await codex.click();
  await total('2.0M');
  await expect(
    usage().getByRole('heading', { name: 'Tokens by type' }).locator('..')
  ).toContainText('Cache writeNot known');
  await codex.click();
  await total('9.4M');
  const antigravity = usage().getByRole('button', { name: /^Antigravity/ });
  await antigravity.click();
  await total('1.0M');
  await expect(usage().getByRole('table')).toContainText('Gemini 4 Hydrogen');
  await antigravity.click();
  await radio('Cost').click();
  await expect(usage()).toContainText('Not complete: 1 model has no price');
  await expect(codex).toContainText('GPT-6.1-Sol has no price');
  await radio('Tokens').click();
  await usage()
    .getByRole('button', { name: /^Machines:/ })
    .click();
  const line = (name: RegExp) => page.getByRole('menuitemcheckbox', { name });
  await expect(line(/All machines/)).toBeChecked();
  await line(/linux-box/).click();
  await expect(line(/linux-box/)).toBeChecked();
  await expect(line(/All machines/)).not.toBeChecked();
  await page.keyboard.press('Escape');
  await total('6.2M');
  await expect(usage()).toContainText('tokens in 3 sessions');
  await other.stopService();
  await expect(usage()).toContainText(
    /linux-box is offline, its numbers are from today at/
  );
  await total('6.2M');
});

test('names a machine that is too old for this', async () => {
  await close();
  await page.route('**/api/v1/usage', (route) =>
    route.fulfill({ status: 404, json: { error: 'Not found' } })
  );
  await page.evaluate(() => localStorage.removeItem('usage-filter'));
  await page.evaluate(() => localStorage.removeItem('usage/local'));
  await page.reload();
  await open();
  await expect(usage()).toContainText(
    'studio-mac needs an update and is not counted'
  );
  await page.unroute('**/api/v1/usage');
});

test('shows nothing of a provider that is turned off', async () => {
  await close();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await settings().getByRole('button', { name: 'Providers' }).click();
  await settings().getByRole('radio', { name: 'studio-mac' }).click();
  await settings()
    .getByRole('button', { name: /^Claude/ })
    .click();
  await settings()
    .getByRole('switch', { name: 'Show how much is used' })
    .click();
  await page.keyboard.press('Escape');
  await open();
  await expect(usage()).toContainText('Off on studio-mac');
});
