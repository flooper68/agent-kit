import { expect, test } from 'vitest';
import { cutName, problemOf, sizeText } from './attached.ts';

test('says how large a file is', () => {
  expect(
    [
      1, 4_096, 999_400, 999_600, 1_240_000, 2_000_000, 9_960_000, 18_300_000,
    ].map(sizeText)
  ).toEqual([
    '1 KB',
    '4 KB',
    '999 KB',
    '1 MB',
    '1.2 MB',
    '2 MB',
    '10 MB',
    '18 MB',
  ]);
});

test('cuts a long name in its middle', () => {
  expect(cutName('import-2026-12-13.log')).toBe('import-2026-12-13.log');
  expect(cutName('measurements-of-december.csv')).toBe(
    'measurements…cember.csv'
  );
  // Not between the two halves of one sign.
  expect(cutName('🦊'.repeat(30))).toBe(
    '🦊'.repeat(12) + '…' + '🦊'.repeat(10)
  );
});

test('says why a file cannot be attached', () => {
  expect(problemOf({ name: 'video.mov', size: 100_000_001 })).toBe(
    'video.mov is larger than 100 MB. Write its path into the message instead.'
  );
  expect(problemOf({ name: 'notes.txt', size: 0 })).toBe('notes.txt is empty.');
  expect(problemOf({ name: 'notes.txt', size: 100_000_000 })).toBeNull();
});
