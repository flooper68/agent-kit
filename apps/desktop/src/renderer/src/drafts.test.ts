import { beforeEach, expect, it } from 'vitest';
import { addToDraft, changeDraft, draftOf, sendDraft } from './drafts.ts';

const stored = new Map<string, string>();
beforeEach(() => {
  stored.clear();
  globalThis.localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  } as unknown as Storage;
});

it('takes away only what was sent', async () => {
  changeDraft('a', { text: 'one' });
  let sent = '';
  await sendDraft('a', async ({ text }) => {
    sent = text;
    changeDraft('a', { text: 'two' });
  });
  expect(sent).toBe('one');
  expect(draftOf('a')).toEqual({ text: 'two', attachments: [] });
});

it('gives back what could not be sent, before what was written since', async () => {
  const image = { id: 'f_1', name: 'a.png', mimeType: 'image/png', size: 1 };
  changeDraft('b', { text: 'one', attachments: [image] });
  const sending = sendDraft('b', async () => {
    changeDraft('b', { text: 'two' });
    throw new Error('It does not answer.');
  });
  await expect(sending).rejects.toThrow('It does not answer.');
  expect(draftOf('b')).toMatchObject({
    text: 'one\ntwo',
    attachments: [image],
  });
});

it('keeps a message that was on its way when the app was closed', () => {
  stored.set(
    'draft:c',
    JSON.stringify({
      text: 'two',
      attachments: [],
      sending: { text: 'one', attachments: [] },
    })
  );
  expect(draftOf('c').text).toBe('one\ntwo');
});

it('puts a message that comes back above the draft', () => {
  const image = { id: 'f_2', name: 'b.png', mimeType: 'image/png', size: 1 };
  changeDraft('e', {
    text: 'see @B',
    mentions: [{ title: 'B', ref: 'mac/t_b', at: 4 }],
  });
  addToDraft('e', {
    text: '@A first',
    attachments: [image],
    mentions: [{ title: 'A', ref: 'mac/t_a', at: 0 }],
  });
  expect(draftOf('e')).toMatchObject({
    text: '@A first\n\nsee @B',
    attachments: [image],
    mentions: [
      { ref: 'mac/t_a', at: 0 },
      { ref: 'mac/t_b', at: 14 },
    ],
  });
});
