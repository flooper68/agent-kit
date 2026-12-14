import { expect, test, type Page } from '@playwright/test';
import type {
  AgentInfo,
  Machine,
  PairingCode,
  ServerEvent,
  Thread,
} from '@agent-kit/protocol';
import { Harness } from './harness.ts';

// The map of the machines, with three services that stand for three computers.

let mac: Harness;
let linux: Harness;
let attic: Harness;
let page: Page;

test.beforeEach(async () => {
  [mac, linux, attic] = ['studio-mac', 'linux-box', 'attic-box'].map(
    (name) => new Harness(name)
  ) as [Harness, Harness, Harness];
  await Promise.all([mac, linux, attic].map((h) => h.startService()));
  ({ page } = await mac.openApp());
});
test.afterEach(async () => {
  for (const h of [mac, linux, attic]) await h.close();
});

const panel = () => page.getByRole('dialog', { name: 'Settings' });
const button = (name: string | RegExp) =>
  panel().getByRole('button', { name, exact: true });
const map = () => page.getByRole('group', { name: 'Map of your machines' });
const card = (name: string) =>
  map().getByRole('button', { name: new RegExp(`^${name}, `) });
const link = (one: string, other: string) =>
  map().getByRole('button', {
    name: new RegExp(`^${one} works with ${other}`),
  });
const details = (name: string) =>
  page.getByRole('region', { name: `Details of ${name}` });
const peers = async (h: Harness) =>
  (await h.call<Machine>('GET', 'machine')).peers.sort();

/** Lets the app into a machine, and that into the others if wanted. */
const add = async (h: Harness, connect: boolean) => {
  await panel().getByRole('button', { name: 'Add a machine' }).first().click();
  await panel().getByLabel('Address').fill(h.address);
  const { code } = await h.call<PairingCode>('POST', 'pairing');
  await panel().getByLabel('One-time code').fill(code);
  await button('Add').click();
  await button(connect ? 'Connect' : 'Not now').click();
  await expect(panel().getByText(/ is added$/)).toBeHidden();
};
const settings = () =>
  page.getByRole('button', { name: 'Settings', exact: true }).click();

test('opens on the map from two machines on, and remembers the list', async () => {
  await settings();
  await expect(map()).toBeHidden();
  await page.getByRole('radio', { name: 'Map' }).click();
  await expect(map()).toContainText('With a second machine');
  await page.evaluate(() => localStorage.removeItem('machines-view'));
  await page.reload();
  await settings();
  await expect(map()).toBeHidden();
  await add(linux, true);
  await expect(link('studio-mac', 'linux-box')).toBeVisible();
  await expect(card('linux-box')).toContainText('Signed in');
  await page.getByRole('radio', { name: 'List' }).click();
  await button('Close').click();
  await settings();
  await expect(page.getByRole('radio', { name: 'List' })).toBeChecked();
  await page.getByRole('radio', { name: 'Map' }).click();

  // A small window has the list only.
  const size = (width: number) => page.setViewportSize({ width, height: 640 });
  await size(700);
  await expect(map()).toBeHidden();
  await expect(page.getByRole('radio', { name: 'Map' })).toBeHidden();
  await expect(panel().getByText('Works with studio-mac')).toBeVisible();
  await size(1000);
  await expect(map()).toBeVisible();
});

test('shows a machine, its work and what it works with', async () => {
  await settings();
  await add(linux, true);
  await add(attic, false);
  const { id } = await linux.call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    title: 'Far away',
    message: { text: 'wait 60000' },
  });
  await expect(card('linux-box')).toContainText('1 working');
  await card('linux-box').click();
  const linuxBox = details('linux-box');
  await expect(linuxBox).toContainText('127.0.0.1');
  await expect(linuxBox).toContainText('studio-mac');
  await expect(linuxBox).not.toContainText('attic-box');
  await page.keyboard.press('Escape');
  await expect(linuxBox).toBeHidden();
  await expect(panel()).toBeVisible();

  // This Mac cannot be removed from its own app.
  await card('studio-mac').click();
  await expect(details('studio-mac')).toBeVisible();
  await expect(button('Remove…')).toBeHidden();
  await card('attic-box').click();
  await button('Remove…').click();
  await page
    .getByRole('dialog', { name: 'Remove attic-box?' })
    .getByRole('button', { name: 'Remove' })
    .click();
  await expect(card('attic-box')).toBeHidden();
  await expect(details('attic-box')).toBeHidden();

  await card('linux-box').click();
  await button('Far away').click();
  await expect(panel()).toBeHidden();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Far away');
  await linux.call('POST', `threads/${id}/stop`);
});

test('connects by dragging, and takes it back', async () => {
  await settings();
  await add(linux, false);
  await add(attic, false);
  await expect(map()).toContainText('Connect two machines');
  const middle = async (name: string) => {
    const box = (await card(name).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const drag = async (from: string, to: string) => {
    const box = (await card(from).boundingBox())!;
    const [start, end] = [await middle(from), await middle(to)];
    await page.mouse.move(box.x + box.width, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 5 });
  };
  await drag('studio-mac', 'attic-box');
  await expect(map()).toContainText('Drop: studio-mac works with attic-box');
  await page.mouse.up();
  await expect(link('studio-mac', 'attic-box')).toBeVisible();
  expect(await peers(mac)).toEqual(['attic-box']);
  expect(await peers(attic)).toEqual(['studio-mac']);

  // Twice is not possible, and dropping beside a machine does nothing.
  await drag('attic-box', 'studio-mac');
  await expect(map()).toContainText('Already works with attic-box');
  await page.mouse.up();
  await drag('attic-box', 'linux-box');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(panel()).toBeVisible();
  expect(await peers(attic)).toEqual(['studio-mac']);

  const on = await link('studio-mac', 'attic-box').evaluate((el) => {
    const path = el as unknown as SVGPathElement;
    const { x, y } = path.getPointAtLength(path.getTotalLength() / 2);
    const svg = path.ownerSVGElement!.getBoundingClientRect();
    return { x: svg.x + x, y: svg.y + y };
  });
  await page.mouse.click(on.x, on.y);
  await button('Remove link').click();
  await expect(link('studio-mac', 'attic-box')).toBeHidden();
  expect(await peers(attic)).toEqual([]);
  await button('Undo').click();
  await expect(link('studio-mac', 'attic-box')).toBeVisible();
  expect(await peers(mac)).toEqual(['attic-box']);
});

test('does everything with the keyboard', async () => {
  await settings();
  await add(linux, true);
  await add(attic, false);
  const press = (key: string) => page.keyboard.press(key);
  await page.getByRole('radio', { name: 'Map' }).focus();
  await press('Tab');
  await press('Tab');
  await press('Tab');
  await expect(card('studio-mac')).toBeFocused();
  await press('ArrowDown');
  await press('ArrowDown');
  await expect(card('attic-box')).toBeFocused();
  // Connect with the first one that is offered.
  await press('l');
  await expect(
    page.getByRole('menuitem', { name: 'studio-mac' })
  ).toBeVisible();
  await press('ArrowDown');
  await press('Enter');
  await expect.poll(() => peers(attic)).toHaveLength(1);
  const [other] = await peers(attic);
  await expect(link(other!, 'attic-box')).toBeVisible();
  await press('Escape');
  await card('attic-box').focus();
  await press('ArrowRight');
  await expect(link(other!, 'attic-box')).toBeFocused();
  await press('Backspace');
  await expect.poll(() => peers(attic)).toEqual([]);
  await expect(card('attic-box')).toBeFocused();
  await press('ArrowUp');
  await press('Enter');
  await expect(details('linux-box')).toBeVisible();
  await press('Escape');
  await expect(card('linux-box')).toBeFocused();
  await press('Escape');
  await expect(panel()).toBeHidden();
});

test('shows a link that only one side has, and repairs it', async () => {
  await settings();
  await add(linux, true);
  await linux.stopService();
  await expect(card('linux-box')).toContainText('Offline');
  await card('linux-box').click();
  await expect(details('linux-box')).toContainText('studio-mac says so');
  await button('Stop working with studio-mac').click();
  await expect(map()).toContainText('linux-box is away and keeps its side');
  expect(await peers(mac)).toEqual([]);
  await linux.startService();
  const half = link('studio-mac', 'linux-box');
  await expect(half).toHaveAccessibleName(/only on one side/, {
    timeout: 20_000,
  });
  await button('studio-mac').click();
  await expect(panel()).toContainText(
    'linux-box still has this link and studio-mac does not.'
  );
  await button('Connect again').click();
  await expect(half).toHaveAccessibleName('studio-mac works with linux-box');
  expect(await peers(mac)).toEqual(['linux-box']);
  expect(await peers(linux)).toEqual(['studio-mac']);
});

test('shows the three providers of each machine and what they need', async () => {
  // The real ones, as the services would report them.
  const agents = ([fake]: AgentInfo[]): AgentInfo[] => [
    { ...fake!, kind: 'claude', plan: 'max' },
    {
      ...fake!,
      kind: 'codex',
      signedIn: false,
      problem: 'Codex is signed out. Run `codex login`.',
    },
    {
      ...fake!,
      kind: 'antigravity',
      installed: false,
      signedIn: false,
      problem: 'Antigravity is not installed.',
    },
  ];
  await page.routeWebSocket(/\/events/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((data) => {
      const event = JSON.parse(String(data)) as ServerEvent;
      if (event.type === 'machine')
        event.machine.agents = agents(event.machine.agents);
      socket.send(JSON.stringify(event));
    });
  });
  await page.reload();
  await settings();
  await add(linux, true);
  const marks = (name: string) => card(name).getByRole('img');
  const labels = (name: string) =>
    marks(name).evaluateAll((all) =>
      all.map((m) => m.getAttribute('aria-label'))
    );
  await expect
    .poll(() => labels('linux-box'))
    .toEqual([
      'Claude: ready on linux-box',
      'Codex: not signed in on linux-box',
      'Antigravity: not installed on linux-box',
    ]);
  await card('linux-box').click();
  const row = (text: string) => details('linux-box').getByText(text);
  await expect(row('Max plan')).toBeVisible();
  await expect(row('Codex is signed out.')).toBeVisible();

  // Away, also after a new start: what was last known.
  await linux.stopService();
  await expect(card('linux-box')).toContainText('Offline');
  await page.reload();
  await settings();
  await expect
    .poll(() => labels('linux-box'))
    .toEqual([
      'Claude: ready on linux-box when last seen',
      'Codex: not signed in on linux-box when last seen',
      'Antigravity: not installed on linux-box when last seen',
    ]);
  await card('linux-box').click();
  await expect(row('Was signed in')).toBeVisible();
  await expect(row('Was not installed')).toBeVisible();
});
