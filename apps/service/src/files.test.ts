import { existsSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Attachment, Item } from '@agent-kit/protocol';
import { cleanName, createFiles } from './files.ts';
import {
  boot,
  call,
  home,
  items,
  lines,
  raw,
  say,
  service,
  settle,
  start,
  token,
  until,
} from './harness.ts';

const post = (name: string, type: string, body = 'bytes') =>
  raw('files', {
    method: 'POST',
    body,
    headers: { 'content-type': type, 'x-file-name': encodeURIComponent(name) },
  });
const upload = async (name: string, type = 'text/plain') =>
  (await (await post(name, type)).json()) as Attachment;
const folder = () => join(home, 'attachments');
const texts = async (id: string) =>
  lines(await items(id)).filter((line) => line.startsWith('text:'));

describe('a name from outside', () => {
  it.each([
    ['notes.txt', 'notes.txt'],
    ['../../etc/passwd', 'passwd'],
    ['C:\\Users\\me\\a b.csv', 'a b.csv'],
    ['two\nlines\u0000.txt', 'two lines .txt'],
    ['.env', '.env'],
    ['..', 'file'],
    ['a/..', 'file'],
    [' . ', 'file'],
    ['', 'file'],
  ])('%j becomes %j', (name, clean) => expect(cleanName(name)).toBe(clean));

  it('keeps the end of a long one', () => {
    const clean = cleanName(`${'ž'.repeat(300)}.report.pdf`);
    expect(Buffer.byteLength(clean)).toBeLessThanOrEqual(200);
    expect(clean).toMatch(/^ž+\.pdf$/);
    expect(Buffer.byteLength(cleanName('😀'.repeat(90)))).toBe(200);
  });
});

it('keeps a file of any kind under its name', async () => {
  const file = await upload('../a b.pdf', 'application/pdf');
  expect(file).toMatchObject({
    name: 'a b.pdf',
    mimeType: 'application/pdf',
    size: 5,
  });
  expect(existsSync(join(folder(), file.id, 'a b.pdf'))).toBe(true);
  const back = await raw(`files/${file.id}`);
  expect(await back.text()).toBe('bytes');
  expect(back.headers.get('content-type')).toBe('application/pdf');
  expect(back.headers.get('x-content-type-options')).toBe('nosniff');
  expect((await upload('x', 'no type')).mimeType).toBe(
    'application/octet-stream'
  );
});

it('refuses what is empty or too large, and keeps nothing of it', async () => {
  const empty = await post('notes.txt', 'text/plain', '');
  expect(empty.status).toBe(400);
  expect(await empty.json()).toEqual({ error: 'notes.txt is empty.' });
  const send = (length: number, chunks: number, whole: boolean) =>
    new Promise<number | null>((resolve) => {
      const req = request(
        {
          port: service.port,
          path: '/api/v1/files',
          method: 'POST',
          headers: {
            authorization: `Bearer ${token()}`,
            ...(length && { 'content-length': length }),
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode!);
        }
      );
      req.on('error', () => resolve(null));
      const chunk = Buffer.alloc(1_000_000);
      const next = (left: number) =>
        left
          ? req.write(chunk, () => next(left - 1))
          : whole
            ? req.end()
            : req.destroy();
      next(chunks);
    });
  expect(await send(100_000_001, 1, false)).not.toBe(200);
  // Without its length in front.
  expect(await send(0, 101, true)).not.toBe(200);
  // The connection breaks.
  expect(await send(5_000_000, 2, false)).toBe(null);
  await settle(100);
  expect(readdirSync(folder())).toEqual([]);
  expect(service.db.all('SELECT * FROM files')).toEqual([]);
  // It sends over 200 MB, which takes longer than 5 seconds on a busy Mac.
}, 30_000);

it('gives the agent the path of every file, and pictures to see', async () => {
  const notes = await upload('my notes.txt');
  const logo = await upload('logo.png', 'image/png');
  const photo = await upload('photo.heic', 'image/heic');
  const at = (file: Attachment) => join(folder(), file.id, file.name);
  const list = `Attached files:\n${[notes, logo, photo].map((f) => `- ${at(f)}`).join('\n')}`;
  const attachments = [notes.id, logo.id, photo.id];
  const t = await start('', { message: { text: 'Look.', attachments } });
  await until(t.id, 'idle');
  expect(await texts(t.id)).toEqual(
    expect.arrayContaining(['text:I see 1 image(s).'])
  );
  expect((await texts(t.id)).join('\n')).toContain(list.split('\n')[1]);
  // The person sees the message as it was written.
  const first = (await items(t.id)).find((i) => i.content.kind === 'user')!;
  expect(first.content).toMatchObject({
    text: 'Look.',
    attachments: [{ name: 'my notes.txt' }, { name: 'logo.png' }, {}],
  });
  const only = await start('', {
    message: { text: ' ', attachments: [notes.id] },
  });
  expect(only.title).toBe('my notes.txt');
});

it('opens files from before they had a folder', async () => {
  writeFileSync(join(folder(), 'f_old'), 'old');
  service.db.run("INSERT INTO files VALUES ('f_old', 'a.png', 'image/png', 3)");
  expect(await (await raw('files/f_old')).text()).toBe('old');
});

it('deletes the files of a deleted thread, if no other one has them', async () => {
  const [mine, shared] = [await upload('mine.txt'), await upload('shared.txt')];
  const both = { text: 'hi', attachments: [mine.id, shared.id] };
  const one = await start('', { message: both });
  const other = await start('', {
    message: { text: 'hi', attachments: [shared.id] },
  });
  await until(one.id, 'idle');
  await until(other.id, 'idle');
  await call('DELETE', `threads/${one.id}`);
  expect(readdirSync(folder())).toEqual([shared.id]);
  await say(other.id, 'still there');
  await call('DELETE', `threads/${other.id}`);
  expect(readdirSync(folder())).toEqual([]);
});

it('deletes a file that was not sent for 30 days', async () => {
  const [sent, old, young] = [
    await upload('sent.txt'),
    await upload('old.txt'),
    await upload('young.txt'),
  ];
  const t = await start('', {
    message: { text: 'hi', attachments: [sent.id] },
  });
  await until(t.id, 'idle');
  const long = new Date(Date.now() - 31 * 24 * 60 * 60_000);
  for (const { id } of [sent, old]) utimesSync(join(folder(), id), long, long);
  await service.close();
  await boot();
  await settle(50);
  expect(readdirSync(folder()).sort()).toEqual([sent.id, young.id].sort());
  expect((await raw(`files/${old.id}`)).status).toBe(404);
  const content: Item['content'] = { kind: 'notice', text: '' };
  expect(
    createFiles(
      service.db,
      home,
      () => 'test',
      () => {}
    ).idsIn(content)
  ).toEqual([]);
});
