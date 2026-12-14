import { expect, it } from 'vitest';
import { fromSent, toSent } from './mentions.tsx';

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
