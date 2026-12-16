import { describe, expect, it } from 'vitest';
import { arrange, moveTo, step, withNew } from './order.ts';

const id = (k: string) => k;

describe('arrange', () => {
  it('keeps the order it knows, the new ones first', () => {
    expect(arrange(['c', 'x', 'a', 'b'], id, ['a', 'b', 'c'], 'first')).toEqual(
      ['x', 'a', 'b', 'c']
    );
  });
  it('puts the new ones last', () => {
    expect(arrange(['c', 'x', 'a'], id, ['a', 'c'], 'last')).toEqual([
      'a',
      'c',
      'x',
    ]);
  });
  it('skips keys of rows that are gone, and an empty order keeps the rows', () => {
    expect(arrange(['b', 'a'], id, ['gone', 'a', 'b'], 'first')).toEqual([
      'a',
      'b',
    ]);
    expect(arrange(['b', 'a'], id, [], 'first')).toEqual(['b', 'a']);
  });
});

describe('withNew', () => {
  it('writes new keys first or last, and keeps keys not shown', () => {
    expect(withNew(['a', 'away'], ['n', 'a'], 'first')).toEqual([
      'n',
      'a',
      'away',
    ]);
    expect(withNew(['a', 'away'], ['a', 'n'], 'last')).toEqual([
      'a',
      'away',
      'n',
    ]);
  });
  it('gives the same list when nothing is new', () => {
    const order = ['a', 'b'];
    expect(withNew(order, ['b'], 'first')).toBe(order);
  });
});

describe('moveTo', () => {
  it('moves a key before another', () => {
    expect(moveTo(['a', 'b', 'c'], ['a', 'b', 'c'], 'c', 'a')).toEqual([
      'c',
      'a',
      'b',
    ]);
  });
  it('moves a key to the end', () => {
    expect(moveTo(['a', 'b', 'c'], ['a', 'b', 'c'], 'a', null)).toEqual([
      'b',
      'c',
      'a',
    ]);
  });
  it('leaves the keys that are not shown in their places', () => {
    expect(moveTo(['a', 'away', 'b', 'c'], ['a', 'b', 'c'], 'c', 'a')).toEqual([
      'c',
      'away',
      'a',
      'b',
    ]);
  });
  it('takes in a key from another list', () => {
    expect(moveTo(['a', 'b'], ['a', 'b'], 'n', 'b')).toEqual(['a', 'n', 'b']);
    expect(moveTo([], [], 'n', null)).toEqual(['n']);
  });
});

describe('step', () => {
  const shown = ['a', 'b', 'c'];
  it('goes up and down', () => {
    expect(step(shown, 'b', -1)).toEqual({ before: 'a' });
    expect(step(shown, 'b', 1)).toEqual({ before: null });
    expect(step(shown, 'a', 1)).toEqual({ before: 'c' });
  });
  it('does nothing at the ends', () => {
    expect(step(shown, 'a', -1)).toBeNull();
    expect(step(shown, 'c', 1)).toBeNull();
    expect(step(shown, 'x', 1)).toBeNull();
  });
});
