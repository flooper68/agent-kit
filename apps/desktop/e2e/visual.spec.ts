import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Harness } from './harness.ts';

// A picture that an agent drew. It is kept apart like a page from a stranger:
// nothing in it runs, and it reaches no address.

let h: Harness;
let app: ElectronApplication;
let page: Page;
let server: Server;
let visits: string[];
let base: string;

test.beforeEach(async () => {
  visits = [];
  server = createServer((req, res) => {
    visits.push(req.url ?? '');
    res.end('x');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  h = new Harness();
  await h.startService();
  ({ app, page } = await h.openApp());
  // Links to the web go to the browser: here they are only written down.
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { opened?: string[] }).opened = opened;
    shell.openExternal = async (url: string) => void opened.push(url);
  });
});
test.afterEach(async () => {
  await h.close();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});
const opened = () =>
  app.evaluate(() => (globalThis as { opened?: string[] }).opened);

const SHOTS = process.env.SHOTS;
const shoot = async (name: string) => {
  if (!SHOTS) return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/${name}-${colorScheme}.png` });
  }
  await page.emulateMedia({ colorScheme: 'light' });
};

const CHART = `<style>h2{font-size:15px;margin:0 0 2px}p{margin:0 0 14px;color:var(--muted-foreground);font-size:12px}.r{display:flex;align-items:center;gap:10px;margin:6px 0;font-size:12px}.r span:first-child{width:150px}.b{height:14px;background:var(--info);border-radius:2px}</style><h2>Two files take 74% of the time</h2><p>Seconds per test file, one run. All together 40 s.</p>${[
  ['test/import.test.ts', 18.4],
  ['test/parse-large.test.ts', 11.2],
  ['test/format.test.ts', 6.1],
  ['test/list.test.ts', 2.3],
  ['test/config.test.ts', 1.4],
]
  .map(
    ([name, s]) =>
      `<div class="r"><span>${name}</span><div class="b" style="width:${Number(s) * 16}px"></div><span>${s}</span></div>`
  )
  .join('')}<a id="web" href="https://example.com/report">The report</a>`;

const start = async (lines: string[]) => {
  await h.call('POST', 'threads', {
    agent: 'fake',
    title: 'Fix the parser',
    folder: h.folder,
    permission: 'full',
    message: { text: lines.join('\n') },
  });
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Fix the parser/ })
    .first()
    .click();
};
const use = (title: string, html: string) =>
  `use show_visual ${JSON.stringify({ title, html })}`;

test('shows a picture, coloured like the app, large on a click', async () => {
  await start([
    use('Time of the tests by file', CHART),
    'The import test reads the export twice.',
  ]);
  const figure = page.getByRole('figure', {
    name: 'Time of the tests by file',
  });
  await expect(figure).toContainText('Shown by Fake');
  const frame = figure.locator('iframe');
  await expect(frame).toHaveAttribute('sandbox', 'allow-same-origin');
  const inside = page.frameLocator('figure iframe');
  await expect(
    inside.getByText('Two files take 74% of the time')
  ).toBeVisible();
  // As high as it is, not more.
  const height = (await frame.boundingBox())!.height;
  expect(height).toBeGreaterThan(150);
  expect(height).toBeLessThanOrEqual(480);
  // The colours follow the theme without loading again.
  const colour = () =>
    frame.evaluate((f: HTMLIFrameElement) =>
      f.contentDocument!.documentElement.style.getPropertyValue('--foreground')
    );
  const light = await colour();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(colour).not.toBe(light);
  await page.emulateMedia({ colorScheme: 'light' });
  // A link to the web opens in the browser.
  await inside.locator('#web').click();
  await expect.poll(opened).toEqual(['https://example.com/report']);
  await shoot('1-chart');

  await figure.getByRole('button', { name: 'Show large' }).click();
  const large = page.getByRole('dialog', { name: 'Time of the tests by file' });
  await expect(
    large.frameLocator('iframe').getByText('Two files take 74%')
  ).toBeVisible();
  await shoot('2-large');
  await page.keyboard.press('Escape');
  await expect(large).toBeHidden();
});

test('runs nothing and reaches no address', async () => {
  // Asked for at all, and those that got an answer. The policy stops the first.
  const asked: string[] = [];
  const answered: string[] = [];
  const web = (url: string) => !/^(file|data|about|blob|devtools):/.test(url);
  page.on('request', (r) => web(r.url()) && asked.push(r.url()));
  page.on('requestfinished', (r) => web(r.url()) && answered.push(r.url()));
  const u = base;
  const attacks = [
    `<link rel="stylesheet" href="${u}/css"><link rel="prefetch" href="${u}/prefetch"><link rel="dns-prefetch" href="//visual-check.invalid">`,
    `<meta http-equiv="refresh" content="0;url=${u}/refresh"><base href="${u}/base/">`,
    `<style>@import url(${u}/import);.x{background:url(${u}/bg)}@font-face{font-family:f;src:url(${u}/font)}.x{font-family:f}</style>`,
    `<img src="${u}/img"><img src="x" onerror="document.body.dataset.ran='img'">`,
    `<svg onload="document.body.dataset.ran='svg'"><image href="${u}/svg"/></svg>`,
    `<script>document.body.dataset.ran='script'</script>`,
    `<iframe src="${u}/frame"></iframe><object data="${u}/object"></object><embed src="${u}/embed"><video src="${u}/video" autoplay></video>`,
    `<form action="${u}/form"><button id="send">Send</button></form>`,
    `<a id="js" href="javascript:document.body.dataset.ran='link'">js</a>`,
    `<a id="same" href="${u}/link">same</a> <a id="top" target="_top" href="${u}/top">top</a> <a id="new" target="_blank" href="${u}/new">new</a>`,
    `<div class="x">Still here</div>`,
  ].join('');
  await start([use('Attacks', attacks)]);
  const figure = page.getByRole('figure', { name: 'Attacks' });
  const inside = page.frameLocator('figure iframe');
  await expect(inside.getByText('Still here')).toBeVisible();
  for (const id of ['#send', '#js', '#same', '#top', '#new'])
    await inside.locator(id).click();
  await page.waitForTimeout(1500);
  const ran = await figure
    .locator('iframe')
    .evaluate(
      (f: HTMLIFrameElement) => f.contentDocument!.body.dataset.ran ?? null
    );
  expect(ran).toBeNull();
  // The frame is still the picture, and the window still the app.
  await expect(inside.getByText('Still here')).toBeVisible();
  await expect(page.getByRole('figure', { name: 'Attacks' })).toBeVisible();
  // Nothing reached the server from the window. The links went to the browser.
  expect(visits).toEqual([]);
  expect(await opened()).toEqual([`${u}/link`, `${u}/top`, `${u}/new`]);
  expect(
    answered.filter(
      (r) => !r.startsWith('http://127.0.0.1:') || r.startsWith(base)
    )
  ).toEqual([]);
  expect(asked.some((r) => r.includes('visual-check'))).toBe(false);
  const html = await figure
    .locator('iframe')
    .evaluate(
      (f: HTMLIFrameElement) => f.contentDocument!.documentElement.outerHTML
    );
  for (const tag of [
    '<link',
    '<script',
    '<iframe',
    '<object',
    '<embed',
    '<base',
    'onerror',
    'onload',
    'javascript:',
  ])
    expect(html).not.toContain(tag);
  expect(html.match(/<meta/g)).toHaveLength(1);
});

test('says that it draws until the picture is there', async () => {
  await start([
    `slow 4000 show_visual ${JSON.stringify({ title: 'Steps for release 2.4', html: '<p>x</p>' })}`,
  ]);
  const drawing = page.getByRole('status').filter({ hasText: 'Drawing…' });
  await expect(drawing).toContainText('Steps for release 2.4');
  await shoot('3-drawing');
  await expect(
    page.getByRole('figure', { name: 'Steps for release 2.4' })
  ).toBeVisible();
});
