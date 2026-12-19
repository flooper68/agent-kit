import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import type { Thread, ThreadList } from '@agent-kit/protocol';
import { addMachine, Harness, keys } from './harness.ts';

// How the sidebar looks and what its rows do, and the tooltips of the app.

let h: Harness;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  h = new Harness('studio-mac');
  await h.startService();
  ({ app, page } = await h.openApp());
  await resize(1200);
});
test.afterEach(() => h.close());

const resize = (width: number, height = 800) =>
  app.evaluate(
    ({ BrowserWindow }, [width, height]) =>
      BrowserWindow.getAllWindows()[0]!.setContentSize(width!, height!),
    [width, height]
  );
/** A thread that has ended its first turn, or that waits or works. */
const start = async (title: string, text = 'hi', more: object = {}, on = h) => {
  const folder = join(on.folder, 'customer-portal-frontend');
  mkdirSync(folder, { recursive: true });
  return on.call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    folder,
    title,
    message: { text },
    ...more,
  });
};
const child = (title: string, message: string) =>
  `call thread_start ${JSON.stringify({ title, message })}`;
const side = () => page.getByRole('navigation');
const named = (title: string) =>
  side().getByRole('button', { name: title, exact: true });
const row = (title: string) =>
  page
    .locator('.row')
    .filter({ has: page.getByRole('button', { name: title, exact: true }) });
const buttons = (title: string) => row(title).locator('.row-buttons button');
const top = () => page.getByRole('main').getByRole('heading', { level: 1 });
const tip = () => page.getByTestId('tip');
const thread = async (title: string) =>
  (await h.call<ThreadList>('GET', 'threads')).threads.find(
    (t) => t.title === title
  )!;
/** The name of what has the focus. */
const focused = () =>
  page.evaluate(
    () =>
      document.activeElement?.getAttribute('aria-label') ??
      document.activeElement?.textContent
  );
const drag = async (to: number) => {
  const { x, width } = (await side().boundingBox())!;
  await page.mouse.move(x + width, 400);
  await page.mouse.down();
  await page.mouse.move(to, 400, { steps: 3 });
  await page.mouse.up();
  await page.mouse.move(700, 400);
};
/** As on a Mac, whose window has its three buttons there, or not. */
const lights = (lights: boolean) =>
  app.evaluate(
    ({ BrowserWindow }, lights) =>
      BrowserWindow.getAllWindows()[0]!.webContents.send('window', {
        lights,
        shown: true,
      }),
    lights
  );

/** What stands on something else, or out of its row. */
const crowded = () =>
  page.evaluate(() => {
    const wrong: string[] = [];
    const text = (e: Element) =>
      e.getAttribute('data-tip') ?? e.textContent ?? '';
    for (const row of document.querySelectorAll('.row')) {
      const box = row.getBoundingClientRect();
      const parts = [
        ...row.querySelectorAll(
          '.row-open, .row-elsewhere, .when, .row-place, .row-fold, .row-mark, [data-tip^="Sends"]'
        ),
      ].map((part) => [text(part), part.getBoundingClientRect()] as const);
      for (const [i, [name, a]] of parts.entries()) {
        if (a.left < box.left || a.right > box.right || a.bottom > box.bottom)
          wrong.push(`${name} leaves its row`);
        for (const [other, b] of parts.slice(i + 1))
          if (
            Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
            Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5
          )
            wrong.push(`${name} on ${other}`);
      }
    }
    return wrong;
  });

test('keeps the rows tall and free of each other at every width', async () => {
  const away = new Harness('travel-mac-of-the-team');
  try {
    await away.startService();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await addMachine(page, away, false);
    await page.keyboard.press('Escape');
    await start('Check every link in the guide for new people', 'hi', {}, away);
    await start(
      'Plan the next release of the customer portal',
      [
        child('Write the notes for the release page', 'run npm test'),
        child('Check the upgrade', 'fail No luck'),
        child('Update the pictures of the guide', 'wait 600000'),
      ].join('\n'),
      { permission: 'ask' }
    );
    const { id } = await start('Compare the date libraries and write it down');
    await h.call('PATCH', `threads/${id}`, { pinned: true });
    await h.call('POST', `threads/${id}/schedules`, {
      text: 'Go on',
      when: { kind: 'once', at: Date.now() + 7_200_000 },
    });
    await start('Watch the tests of all packages', 'background 600000');
    await expect(page.locator('.row')).toHaveCount(7);
    await expect(
      page.locator('.dot[data-kind="failed"]').first()
    ).toBeVisible();

    await expect
      .poll(async () => (await side().boundingBox())!.width)
      .toBe(280);
    away.sleep();
    await expect(
      row('Check every link in the guide for new people')
    ).toHaveAttribute('data-away', 'true', { timeout: 30_000 });
    for (const width of [200, 239, 241, 280, 420]) {
      await drag(width);
      expect((await side().boundingBox())!.width).toBe(width);
      const heights = await page
        .locator('.row')
        .evaluateAll((rows) =>
          rows.map((r) => [
            'line' in (r as HTMLElement).dataset,
            r.getBoundingClientRect().height,
          ])
        );
      for (const [line, height] of heights) expect(height).toBe(line ? 38 : 62);
      expect(await crowded(), `at ${width}`).toEqual([]);
    }
    // The state of a machine is a word where it has room, or an icon.
    const state = page.locator('.row').getByText('· Offline');
    await expect(state).toBeVisible();
    await drag(200);
    await expect(state).toBeHidden();
    away.wake();
  } finally {
    await away.close();
  }
});

test('keeps the width that somebody chose', async () => {
  await drag(333);
  await page.reload();
  await expect.poll(async () => (await side().boundingBox())!.width).toBe(333);
});

test('shows Pin, Settle and More on the row under the mouse', async () => {
  await start('Other');
  await start('Boss');
  await start('Works', 'wait 600000');
  await start('Asks', 'run npm test', { permission: 'ask' });
  const shown = (title: string) =>
    expect(row(title).locator('.row-buttons')).toHaveCSS('opacity', '1');
  await page.mouse.move(700, 400);
  await expect(row('Boss').locator('.row-buttons')).toHaveCSS('opacity', '0');
  await row('Boss').hover();
  await shown('Boss');
  await expect(row('Other').locator('.row-buttons')).toHaveCSS('opacity', '0');
  expect(
    await buttons('Boss').evaluateAll((all) =>
      all.map((b) => (b as HTMLElement).dataset.tip)
    )
  ).toEqual(['Pin', 'Settle', 'More']);

  // They open no thread.
  await buttons('Boss').nth(0).click();
  // Pinned, it stands in a section of its own on top.
  await expect(page.locator('nav .section').first()).toHaveText('Pinned');
  await expect(page.locator('.row').first()).toContainText('Boss');
  await expect(page.locator('.row[data-selected]')).toHaveCount(0);
  await row('Boss').hover();
  await buttons('Boss').nth(0).click();
  await expect(side().getByRole('button', { name: 'Pinned' })).toHaveCount(0);

  // While it works or asks, Settle is pale and says why.
  for (const [title, why] of [
    ['Works', 'Settle: Works now. Stop it first.'],
    ['Asks', 'Settle: Waits for your answer. Stop it first.'],
  ] as const) {
    await row(title).hover();
    const settle = row(title).getByRole('button', { name: why });
    await settle.hover();
    await expect(tip()).toHaveText(why);
    await settle.click({ force: true });
    await page.waitForTimeout(200);
    expect((await thread(title)).archived).toBe(false);
  }
  // What it waits for stays in sight, beside the buttons.
  await expect(
    row('Asks').locator('.row-buttons .dot[data-kind="needs"]')
  ).toBeVisible();

  // The row below moves up, so the second click is not for it.
  await row('Boss').hover();
  await buttons('Boss').nth(1).dblclick();
  await expect(row('Boss')).toBeHidden();
  await page.waitForTimeout(300);
  expect((await thread('Other')).archived).toBe(false);

  await side().getByRole('button', { name: 'Settled' }).click();
  await row('Boss').hover();
  await expect(buttons('Boss')).toHaveCount(2);
  await buttons('Boss').nth(0).click();
  await expect(side().getByRole('button', { name: 'Settled' })).toBeHidden();
  await expect(row('Boss')).toBeVisible();
});

test('asks before Settle ends what runs in the background', async () => {
  await start('Watch the import', 'background 600000');
  const settle = row('Watch the import').getByRole('button', {
    name: 'Settle…',
  });
  await expect(settle).toHaveCount(1);
  await row('Watch the import').hover();
  await settle.click();
  const question = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  await expect(question).toContainText('Settle “Watch the import”?');
  await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(question).toBeHidden();
  // A click in the question did not open the thread.
  await expect(page.locator('.row[data-selected]')).toHaveCount(0);
  await row('Watch the import').hover();
  await settle.click();
  await question.getByRole('button', { name: 'Settle' }).click();
  await expect(row('Watch the import')).toBeHidden();
});

test('goes through the rows and their buttons with the arrow keys', async () => {
  // One after the other, the latest change is on top.
  for (const title of ['Three', 'Two', 'One']) {
    await start(title);
    await expect.poll(async () => (await thread(title)).status).toBe('idle');
  }
  await start(`Boss`, child('Worker', 'hi'));
  await expect(page.locator('.row')).toHaveCount(5);
  await named('Boss').click();
  await expect(top()).toHaveText('Boss');
  // One stop for Tab, at the open row.
  expect(await side().locator('.row [tabindex="0"]').count()).toBe(1);
  // After New thread, Home and the button of Projects.
  await side().getByRole('button', { name: 'New project' }).focus();
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('Threads');
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('Boss');
  const fold = row('Boss').getByRole('button', { name: '1 child thread' });
  if ((await fold.getAttribute('aria-expanded')) === 'true')
    await page.keyboard.press('ArrowLeft');
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('ArrowRight');
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('ArrowDown');
  expect(await focused()).toBe('Worker');
  // A child has no Pin.
  await expect(buttons('Worker')).toHaveCount(2);
  await page.keyboard.press('End');
  expect(await focused()).toBe('Three');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  expect(await focused()).toBe('One');

  // The buttons of the row with the focus are there.
  await expect(row('One').locator('.row-buttons')).toHaveCSS('opacity', '1');
  await page.keyboard.press('ArrowRight');
  expect(await focused()).toBe('Pin');
  await expect(tip()).toHaveText('Pin');
  await page.keyboard.press('Enter');
  // It went to the top, and the focus with it.
  await expect(page.locator('.row').first()).toContainText('One');
  await expect.poll(focused).toBe('Unpin');
  await page.keyboard.press('Space');
  await expect.poll(focused).toBe('Pin');
  await expect(side().getByRole('button', { name: 'Pinned' })).toHaveCount(0);

  await page.keyboard.press('ArrowRight');
  expect(await focused()).toBe('Settle');
  await page.keyboard.press('ArrowRight');
  expect(await focused()).toBe('Actions for One');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  await expect.poll(focused).toBe('Actions for One');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  // It is away, so the focus goes on to the next one.
  await expect(row('One')).toBeHidden();
  await expect.poll(focused).toBe('Two');
  await page.keyboard.press('Enter');
  await expect(top()).toHaveText('Two');
});

test('keeps its head in order, with and without the buttons of a Mac', async () => {
  await start('Ask me', 'run npm test', { permission: 'ask' });
  const hide = page.getByRole('button', { name: 'Hide the sidebar' });
  const show = page.getByRole('button', { name: 'Show the sidebar' });
  const brand = side().getByText('Agent Kit', { exact: true });
  const seen = async () => {
    const [name, box] = await Promise.all([
      brand.boundingBox(),
      side().locator('.brand').boundingBox(),
    ]);
    return name!.y < box!.y + box!.height;
  };
  await drag(280);
  for (const [on, x] of [
    [true, 80],
    [false, 14],
  ] as const) {
    await lights(on);
    await expect.poll(async () => (await hide.boundingBox())!.x).toBe(x);
    for (const [width, name] of [
      [200, !on],
      [280, true],
      [420, true],
    ] as const) {
      await drag(width);
      expect(await seen(), `${width} ${on}`).toBe(name);
      const search = (await side()
        .getByRole('button', { name: 'Search' })
        .boundingBox())!;
      expect(search.x + search.width).toBeLessThanOrEqual(width - 12);
      expect(search.x + search.width).toBeGreaterThan(width - 20);
    }
    // The button does not move under the mouse.
    await hide.click();
    expect((await show.boundingBox())!.x).toBe(x);
    const head = page.getByRole('banner').or(page.locator('header')).first();
    const names = await head
      .getByRole('button')
      .evaluateAll((all) => all.slice(0, 4).map((b) => b.ariaLabel));
    expect(names).toEqual([
      'Show the sidebar',
      'New thread',
      'Search',
      '1 waits for your answer',
    ]);
    await show.click();
  }
  // The free parts move the window, the buttons do not.
  const region = (what: string) =>
    side()
      .locator(what)
      .first()
      .evaluate((e) =>
        getComputedStyle(e).getPropertyValue('-webkit-app-region')
      );
  expect(await region('.side-head')).toBe('drag');
  expect(await region('.side-head button')).toBe('no-drag');
});

test('keeps the title in sight in the smallest window', async () => {
  const { id } = await start('Plan the next release of the portal');
  await h.call('POST', `threads/${id}/schedules`, {
    text: 'Go on',
    when: { kind: 'once', at: Date.now() + 7_200_000 },
  });
  await start('Ask me', 'run npm test', { permission: 'ask' });
  await named('Plan the next release of the portal').click();
  await expect(top()).toHaveText('Plan the next release of the portal');
  await resize(640, 480);
  await expect(side()).toHaveCount(0);
  await lights(true);
  const clock = page.locator('[data-tip="Scheduled messages"]');
  await expect(clock).toBeVisible();
  const [title, time] = [
    (await top().boundingBox())!,
    (await clock.boundingBox())!,
  ];
  expect(title.width).toBeGreaterThan(60);
  expect(title.x + title.width).toBeLessThanOrEqual(time.x);
});

test('lets the dots rest for who wants no motion, and out of sight', async () => {
  await start('Ask me', 'run npm test', { permission: 'ask' });
  const ring = () =>
    page.locator('.when .dot').evaluate((dot) => {
      const { animationName, animationPlayState } = getComputedStyle(
        dot,
        '::after'
      );
      return `${animationName} ${animationPlayState}`;
    });
  await expect(page.locator('.when .dot')).toBeVisible();
  expect(await ring()).toBe('ring running');
  const tell = (shown: boolean) =>
    app.evaluate(
      ({ BrowserWindow }, shown) =>
        BrowserWindow.getAllWindows()[0]!.webContents.send('window', {
          lights: false,
          shown,
        }),
      shown
    );
  await tell(false);
  await expect.poll(ring).toBe('ring paused');
  await tell(true);
  await expect.poll(ring).toBe('ring running');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await ring()).toMatch(/^none/);
});

test('says the name of a thing after a moment, and beside the list', async () => {
  await start('Compare the date libraries and write it down');
  await start('Short', 'run npm test', { permission: 'ask', folder: null });
  await drag(280);
  const hide = page.getByRole('button', { name: 'Hide the sidebar' });
  await page.mouse.move(700, 400);
  await page.waitForTimeout(400);
  await hide.hover();
  await page.waitForTimeout(200);
  await expect(tip()).toHaveCount(0);
  await expect(tip()).toHaveText(`Hide the sidebar${keys('⌘B')}`);
  // The next one comes at once.
  await side().getByRole('button', { name: 'Search' }).hover();
  await page.waitForTimeout(150);
  await expect(tip()).toHaveText(`Search${keys('⌘K')}`);
  await page.keyboard.press('Escape');
  await expect(tip()).toHaveCount(0);

  // On a row the whole title, when it is cut. Beside the sidebar.
  const long = named('Compare the date libraries and write it down');
  await long.hover({ position: { x: 20, y: 8 } });
  await expect(tip()).toHaveText(
    'Compare the date libraries and write it downcustomer-portal-frontend'
  );
  expect((await tip().boundingBox())!.x).toBeGreaterThanOrEqual(280);
  await named('Short').hover({ position: { x: 10, y: 8 } });
  await page.waitForTimeout(600);
  await expect(tip()).toHaveCount(0);
  // Its dot and its mark have their own words.
  await row('Short').locator('.row-buttons .dot').hover();
  await expect(tip()).toHaveText('Needs you: Run a command');
  await row('Short').locator('.row-mark').hover();
  await expect(tip()).toHaveText(/^Fake, /);
  // Also a button that can do nothing now.
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await expect(send).toBeDisabled();
  const { x, y } = (await send.boundingBox())!;
  await page.mouse.move(x + 8, y + 8);
  await expect(tip()).toHaveText(/^Send/);
  // A click ends it, and it does not come back by itself.
  await side().getByRole('button', { name: 'New thread' }).hover();
  await hide.hover();
  await expect(tip()).toBeVisible();
  await hide.click();
  await expect(tip()).toHaveCount(0);
  // Now another button is under the pointer, which has not moved.
  const show = page.getByRole('button', { name: 'Show the sidebar' });
  const there = (await show.boundingBox())!;
  await page.waitForTimeout(700);
  await expect(tip()).toHaveCount(0);
  await page.mouse.move(there.x + 5, there.y + 5);
  await page.mouse.move(there.x + 7, there.y + 7);
  await expect(tip()).toHaveText(`Show the sidebar${keys('⌘B')}`);
});

/** Icons without a word beside them and without a tooltip, and slow grey tooltips. */
const unnamed = () =>
  page.evaluate(() => {
    const seen = (e: Element) =>
      e.checkVisibility() && e.getBoundingClientRect().width > 0;
    const about = (e: Element) => e.outerHTML.slice(0, 160);
    const bare = [
      ...document.querySelectorAll(
        'button:not([role="switch"]), a, [role="img"]'
      ),
    ]
      .filter(seen)
      .filter(
        (e) =>
          !(e as HTMLElement).innerText?.trim() &&
          !e.closest('[data-tip]') &&
          !e.closest('[data-map]')
      );
    return [...bare, ...document.querySelectorAll('body [title]')].map(about);
  });

test('names every icon, on every screen', async () => {
  const { id } = await start(
    'Boss',
    [child('Worker', 'hi'), '| a | b |\n|---|---|', 'think about it'].join('\n')
  );
  await h.call('POST', `threads/${id}/schedules`, {
    text: 'Go on',
    when: { kind: 'once', at: Date.now() + 7_200_000 },
  });
  const look = async (where: string) => {
    await page.waitForTimeout(400);
    expect(await unnamed(), where).toEqual([]);
  };
  await look('New thread');
  await named('Boss').click();
  await page.getByRole('button', { name: 'Show activity' }).click();
  await look('a thread and its activity');
  await h.menu('Search…');
  await look('Search');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Overview' }).first().click();
  await look('Overview');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  for (const name of ['Limits', 'Tokens', 'Cost']) {
    const usage = page.getByRole('dialog', { name: 'Usage' });
    await usage.getByRole('radio', { name, exact: true }).click();
    await look(`Usage, ${name}`);
  }
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  for (const name of ['Machines', 'Providers', 'Threads', 'Working alone']) {
    await settings.getByRole('button', { name, exact: true }).click();
    await look(`Settings, ${name}`);
  }
});

test('keeps threads where they are put: new on top, Pinned by dragging, and Move up', async () => {
  const titles = () => page.locator('nav .row .row-open').allTextContents();
  const sections = () => page.locator('nav .section').allTextContents();
  for (const title of ['One', 'Two', 'Three']) {
    await start(title);
    await expect(row(title)).toBeVisible();
  }
  await expect.poll(titles).toEqual(['Three', 'Two', 'One']);
  await expect.poll(async () => (await thread('One')).status).toBe('idle');

  // Work moves no row.
  const { id, updatedAt } = await thread('One');
  await h.call('POST', `threads/${id}/messages`, { text: 'again' });
  await expect
    .poll(async () => (await thread('One')).updatedAt)
    .toBeGreaterThan(updatedAt);
  await page.mouse.move(700, 400);
  await page.waitForTimeout(500);
  expect(await titles()).toEqual(['Three', 'Two', 'One']);

  // Dragged, a thread stays where it was dropped.
  await row('One').dragTo(row('Three'), { targetPosition: { x: 40, y: 4 } });
  await expect.poll(titles).toEqual(['One', 'Three', 'Two']);

  // Pinned with the button, it goes into Pinned. Dropped there, another one
  // is pinned at that place.
  await row('Two').hover();
  await buttons('Two').nth(0).click();
  await expect.poll(sections).toEqual(['Pinned', 'Projects', 'Threads']);
  await row('Three').dragTo(row('Two'), { targetPosition: { x: 40, y: 4 } });
  await expect.poll(titles).toEqual(['Three', 'Two', 'One']);
  await expect.poll(async () => (await thread('Three')).pinned).toBe(true);
  if (process.env.SHOTS) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.SHOTS}/pinned.png` });
  }

  // Dragged out of Pinned below One, it is unpinned there.
  await row('Two').dragTo(row('One'), {
    targetPosition: { x: 40, y: 58 },
  });
  await expect.poll(titles).toEqual(['Three', 'One', 'Two']);
  await expect.poll(async () => (await thread('Two')).pinned).toBe(false);

  // Without the mouse: Move up in the menu, and none at the top.
  await row('Two').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move up' }).click();
  await expect.poll(titles).toEqual(['Three', 'Two', 'One']);
  await row('Two').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Move up' })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Move down' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Pinned folds, and the order stays after the app starts again.
  await side().getByRole('button', { name: 'Pinned' }).click();
  await expect.poll(titles).toEqual(['Two', 'One']);
  await page.reload();
  await expect.poll(titles).toEqual(['Two', 'One']);
  await side().getByRole('button', { name: 'Pinned' }).click();
  await expect.poll(titles).toEqual(['Three', 'Two', 'One']);

  // A new thread goes on top of Threads.
  await start('Four');
  await expect.poll(titles).toEqual(['Three', 'Four', 'Two', 'One']);

  // Next Thread goes down the list as it is shown.
  const heading = page.getByRole('main').getByRole('heading', { level: 1 });
  await row('Three').click();
  for (const next of ['Four', 'Two', 'One', 'Three']) {
    await h.menu('Next Thread');
    await expect(heading).toHaveText(next);
  }

  // Pinned with the button, a thread goes last in Pinned, also when it was
  // pinned before; unpinned, it goes back to its place in Threads.
  const pin = async (title: string) => {
    await row(title).hover();
    await buttons(title).nth(0).click();
  };
  await pin('One');
  await expect.poll(titles).toEqual(['Three', 'One', 'Four', 'Two']);
  await pin('Three');
  await expect.poll(titles).toEqual(['One', 'Four', 'Two', 'Three']);
  await pin('Four');
  await expect.poll(titles).toEqual(['One', 'Four', 'Two', 'Three']);
  await expect.poll(sections).toEqual(['Pinned', 'Projects', 'Threads']);
  await pin('Three');
  await expect.poll(titles).toEqual(['One', 'Four', 'Three', 'Two']);
  await expect.poll(async () => (await thread('Three')).pinned).toBe(true);
});
