import { expect, it } from 'vitest';
import { fold, PROTOCOL_VERSION } from './index.ts';

it('has a version number', () => expect(PROTOCOL_VERSION).toBe(4));

it('folds capitals and accents for searching, and keeps the length', () => {
  const text = 'Žluťoučký KŮŇ';
  expect(fold(text)).toBe('zlutoucky kun');
  expect(fold(text)).toHaveLength(text.length);
});
