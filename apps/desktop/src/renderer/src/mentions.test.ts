import { expect, it } from 'vitest';
import { fromSent, mentionTitle, toSent } from './mentions.tsx';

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

it('keeps an "@" in a title, and finds the mention again', () => {
  const title = mentionTitle('Ask @bob  about\nit');
  expect(title).toBe('Ask ＠bob about it');
  const sent = toSent(`See @${title} now`, [{ title, ref: 'mac/t_1', at: 4 }]);
  expect(sent).toBe('See @Ask ＠bob about it (mac/t_1) now');
  expect(fromSent(sent).mentions).toEqual([{ title, ref: 'mac/t_1', at: 4 }]);
});
