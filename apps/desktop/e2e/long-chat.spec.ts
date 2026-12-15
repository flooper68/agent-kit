import { expect, test, type Page } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { Harness } from './harness.ts';

// A thread that worked for days opens as fast as a new one: only the rows
// near the window are drawn.

const QUESTIONS = 1250; // Four items each: 5,000 items.
let h: Harness;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  const make = (title: string) =>
    h.call<{ id: string }>('POST', 'threads', {
      title,
      agent: 'fake',
      message: { text: 'say hello there' },
      folder: h.folder,
    });
  const { id } = await make('Long one');
  await make('Short one');
  await expect
    .poll(async () => {
      const { threads } = await h.call<{
        threads: { title: string; status: string }[];
      }>('GET', 'threads');
      return threads.every((t) => t.status !== 'working');
    })
    .toBe(true);
  await h.stopService();
  // Written straight into the service's own test data.
  const db = new DatabaseSync(join(h.folder, 'home', 'agent-kit.db'));
  const put = db.prepare('INSERT INTO items VALUES (?,?,?,?,?,?,?,?,?)');
  let n = 100;
  const add = (kind: string, content: object) => {
    n++;
    put.run(
      `x${n}`,
      id,
      n,
      2,
      'done',
      kind,
      JSON.stringify({ kind, ...content }),
      Date.now(),
      1000 + n
    );
  };
  db.exec('BEGIN');
  for (let i = 0; i < QUESTIONS; i++) {
    add('user', {
      from: { kind: 'person' },
      text: `Question ${i} about item${i}x`,
      attachments: [],
    });
    add('reasoning', { text: 'Let me look.' });
    add('tool', {
      callId: `c${i}`,
      name: 'Bash',
      input: { command: `ls step${i}` },
      output:
        `file${i}.txt\n`.repeat(20) +
        // The last ones are long: they come cut.
        (i >= QUESTIONS - 2 ? `${'y'.repeat(3000)} end of output ${i}` : ''),
    });
    add('text', {
      text: `Here it is, **number ${i}**:\n\n\`\`\`ts\nconst a = ${i};\n\`\`\``,
    });
  }
  db.exec('COMMIT');
  db.close();
  await h.startService();
  ({ page } = await h.openApp());
});
test.afterEach(() => h.close());

const log = () => page.getByRole('log');
const row = (title: string) =>
  page
    .getByRole('navigation')
    .getByRole('button', { name: new RegExp(`^${title}`) })
    .first();
const drawn = () => log().locator('[data-key]').count();
const open = async (title: string, text: string) => {
  const at = Date.now();
  await row(title).click();
  await expect(log().getByText(text).first()).toBeVisible({ timeout: 30_000 });
  return Date.now() - at;
};

test('opens a thread of 5,000 items fast, at its end', async () => {
  await expect(row('Long one')).toBeVisible();
  const last = `number ${QUESTIONS - 1}`;
  const times = [];
  for (let i = 0; i < 2; i++) {
    await open('Short one', 'hello there');
    times.push(await open('Long one', last));
  }
  console.log('Opened in', times.join(' '), 'ms');
  expect(Math.min(...times)).toBeLessThan(2000);
  expect(await drawn()).toBeLessThanOrEqual(400);
  await expect(page.getByRole('button', { name: 'Latest' })).toBeHidden();
});

test('scrolls to the first message and back, and keeps what was open', async () => {
  test.setTimeout(120_000);
  await open('Long one', `number ${QUESTIONS - 1}`);
  // Open the last step, then go far away.
  const step = log().getByRole('button', {
    name: new RegExp(`ls step${QUESTIONS - 1}`),
  });
  await step.click();
  await expect(step).toHaveAttribute('aria-expanded', 'true');
  // It came cut, and opened it is whole.
  await expect(
    log().getByText(`end of output ${QUESTIONS - 1}`, { exact: false })
  ).toBeVisible();
  const first = log().getByText('Question 0 about item0x');
  for (let i = 0; i < 400 && !(await first.isVisible()); i++)
    await log().evaluate((box) => (box.scrollTop -= 3000));
  await expect(first).toBeVisible();
  expect(await drawn()).toBeLessThanOrEqual(400);
  // On the way the place stayed: the first rows are drawn, not the last.
  await expect(log().getByText(`number ${QUESTIONS - 1}`)).toHaveCount(0);

  await page.getByRole('button', { name: 'Latest' }).click();
  await expect(log().getByText(`number ${QUESTIONS - 1}`)).toBeInViewport();
  await expect(step).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('button', { name: 'Latest' })).toBeHidden();
});

test('opens a found message in the middle, with what stands around it', async () => {
  await open('Long one', `number ${QUESTIONS - 1}`);
  await page
    .getByRole('navigation')
    .getByRole('button', { name: 'Search' })
    .click();
  await page.getByRole('combobox', { name: 'Search' }).fill('item617x');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(log().locator('.found')).toBeInViewport();
  await expect(log().locator('.found')).toContainText('item617x');
  await expect(log().getByText('number 616')).toBeAttached();
  expect(await drawn()).toBeLessThanOrEqual(400);
  // From there it goes on downwards.
  const later = log().getByText('Question 800 about item800x');
  for (let i = 0; i < 400 && !(await later.isVisible()); i++)
    await log().evaluate((box) => (box.scrollTop += 3000));
  await expect(later).toBeVisible();
});

test('says where the rest of a cut step is when that machine is away', async () => {
  await open('Long one', `number ${QUESTIONS - 1}`);
  await h.stopService();
  await log()
    .getByRole('button', { name: new RegExp(`ls step${QUESTIONS - 2}`) })
    .click();
  await expect(
    log().getByText(/^The rest is on .+, which does not answer\.$/)
  ).toBeVisible({ timeout: 20_000 });
  await expect(log().getByText(`end of output ${QUESTIONS - 2}`)).toHaveCount(
    0
  );
});
