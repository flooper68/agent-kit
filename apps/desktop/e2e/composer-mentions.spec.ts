import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Harness } from './harness.ts';

let h: Harness;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  ({ page } = await h.openApp());
});
test.afterEach(() => h.close());

const shot = async (name: string) => {
  if (!process.env.SHOTS) return;
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.waitForTimeout(300);
    await page.screenshot({
      path: `${process.env.SHOTS}/${name}-${theme}.png`,
    });
  }
  await page.emulateMedia({ colorScheme: 'light' });
};

test('supports prompt-start /command, mid-message /skill, Escape dismiss, and @file/@folder + @thread mentions', async () => {
  const work = join(h.folder, 'sample-repo');
  mkdirSync(join(work, 'src/components'), { recursive: true });
  writeFileSync(join(work, 'README.md'), '# Sample Repo\n');
  writeFileSync(join(work, 'src/parser.ts'), 'export const parse = () => 1;\n');
  writeFileSync(
    join(work, 'src/components/Header.tsx'),
    'export const Header = () => null;\n'
  );

  // Create a sibling thread so @ mentions show both workspace files & threads.
  await h.call('POST', 'threads', {
    agent: 'fake',
    folder: work,
    title: 'Parser design notes',
    message: { text: 'Initial notes.' },
  });
  await h.call('POST', 'threads', {
    agent: 'fake',
    folder: work,
    title: 'Active workspace',
    message: { text: 'Ready in workspace.' },
  });

  await page
    .getByRole('navigation')
    .locator('.row-open', { hasText: 'Active workspace' })
    .click();
  const message = page.getByRole('textbox', { name: 'Message' });

  // 1. Prompt-start /command shows all commands & skills (with skill badge).
  await message.fill('/');
  const commandsList = page.getByRole('listbox', { name: 'Commands' });
  await expect(commandsList).toBeVisible();
  await expect(
    commandsList.getByRole('option', { name: /\/compact/ })
  ).toBeVisible();
  await expect(
    commandsList.getByRole('option', { name: /\/review/ })
  ).toBeVisible();

  // Escape dismisses the current trigger; typing another char re-opens it.
  await page.keyboard.press('Escape');
  await expect(commandsList).toBeHidden();
  await message.pressSequentially('r');
  await expect(commandsList).toBeVisible();
  await expect(
    commandsList.getByRole('option', { name: /\/review/ })
  ).toBeVisible();

  // 2. Mid-message /skill excludes session-only commands (/compact, /clear).
  await message.fill('please run /');
  const skillsList = page.getByRole('listbox', { name: 'Skills' });
  await expect(skillsList).toBeVisible();
  await expect(
    skillsList.getByRole('option', { name: /\/review/ })
  ).toBeVisible();
  await expect(
    skillsList.getByRole('option', { name: /\/compact/ })
  ).toHaveCount(0);
  await message.press('Enter');
  await expect(message).toHaveValue('please run /review ');

  // 3. @ mentions in a workspace show both Files & folders and Threads.
  await message.pressSequentially('on @par');
  const mentionList = page.getByRole('listbox', { name: 'Files and threads' });
  await expect(mentionList).toBeVisible();
  await expect(mentionList.getByText('Files & folders')).toBeVisible();
  await expect(mentionList.getByText('Threads')).toBeVisible();
  await expect(
    mentionList.getByRole('option', { name: /parser\.ts/ })
  ).toBeVisible();
  await expect(
    mentionList.getByRole('option', { name: /Parser design notes/ })
  ).toBeVisible();
  await shot('composer-workspace-mentions');

  // Selecting the file inserts @src/parser.ts cleanly.
  await mentionList.getByRole('option', { name: /parser\.ts/ }).click();
  await expect(message).toHaveValue('please run /review on @src/parser.ts ');

  // Folder mention works too.
  await message.pressSequentially('and @comp');
  await expect(
    page.getByRole('option', { name: /^components\// })
  ).toBeVisible();
  await message.press('Enter');
  await expect(message).toHaveValue(
    'please run /review on @src/parser.ts and @src/components/ '
  );

  // Accepting a suggestion before an existing trailing space advances past the
  // space and closes the popover cleanly without duplicating whitespace.
  await message.fill('/gr rest');
  await message.press('Home');
  for (let i = 0; i < 3; i++) await message.press('ArrowRight');
  await expect(page.getByRole('listbox', { name: 'Commands' })).toBeVisible();
  await message.press('Enter');
  await expect(message).toHaveValue('/greet rest');
  await expect(page.getByRole('listbox', { name: 'Commands' })).toBeHidden();
});
