import { expect, it } from 'vitest';
import { fromSent, mentionTitle, splitSent, toSent } from './mentions.tsx';

it('makes a sent text into a draft again, with the same addresses', () => {
  const sent =
    'Ask @Build it (mac/t_1) and\n@Build it (linux-box/t_2), not me@example.com (a/b)';
  const { text, mentions } = fromSent(sent);
  expect(text).toBe('Ask @Build it and\n@Build it, not me@example.com (a/b)');
  expect(mentions.map(({ ref, at }) => [ref, at])).toEqual([
    ['mac/t_1', 4],
    ['linux-box/t_2', 18],
  ]);
  expect(toSent(text, mentions)).toBe(sent);
  expect(fromSent('')).toEqual({ text: '', mentions: [] });
});

it('keeps an "@" in a title, and finds the mention again by its thread', () => {
  const title = mentionTitle('Fix  @mentions\nnow');
  expect(title).toBe('Fix @mentions now');
  const sent = toSent(`See @${title} soon`, [{ title, ref: 'mac/t_1', at: 4 }]);
  expect(sent).toBe('See @Fix @mentions now (mac/t_1) soon');
  const titleOf = (ref: string) =>
    ref === 'mac/t_1' ? 'Fix @mentions now' : undefined;
  expect(fromSent(sent, titleOf)).toEqual({
    text: 'See @Fix @mentions now soon',
    mentions: [{ title, ref: 'mac/t_1', at: 4 }],
  });
  // A thread this app does not know: from the last "@".
  expect(fromSent(sent).mentions).toEqual([
    { title: 'mentions now', ref: 'mac/t_1', at: 9 },
  ]);
  expect(splitSent('mail me@example.com (mac/t_1)')).toEqual([
    { text: 'mail me' },
    { title: 'example.com', ref: 'mac/t_1' },
  ]);
  expect(splitSent('no mention (mac/t_1)')).toEqual([
    { text: 'no mention (mac/t_1)' },
  ]);
});
