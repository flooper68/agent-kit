import { expect, test } from 'vitest';
import {
  canBeText,
  cutName,
  isLongPaste,
  linesOf,
  pastedName,
  pathText,
  problemOf,
  sizeText,
} from './attached.ts';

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

test('makes a file of a text that is longer than 10,000 signs', () => {
  expect(isLongPaste('a'.repeat(10_000))).toBe(false);
  expect(isLongPaste('a'.repeat(10_001))).toBe(true);
  expect([
    linesOf('one'),
    linesOf('one\ntwo'),
    linesOf('one\r\ntwo\r\n'),
  ]).toEqual([1, 2, 2]);
});

test('gives each pasted text a name of its own', () => {
  expect(pastedName(['notes.txt'])).toBe('pasted-text.txt');
  expect(pastedName(['pasted-text.txt'])).toBe('pasted-text-2.txt');
  // The first one was removed.
  expect(pastedName(['pasted-text-2.txt'])).toBe('pasted-text-3.txt');
});

test('puts only a pasted text of at most 1 MB back', () => {
  const can = (name: string, size = 20_000) => canBeText({ name, size });
  expect(can('pasted-text.txt')).toBe(true);
  expect(can('pasted-text-12.txt')).toBe(true);
  expect(can('pasted-text.txt', 1_000_001)).toBe(false);
  expect(can('notes.txt')).toBe(false);
});

test('writes a path with a space in it between backticks', () => {
  expect(pathText('/home/anna/data')).toBe('/home/anna/data ');
  expect(pathText('/home/anna/my data')).toBe('`/home/anna/my data` ');
});
