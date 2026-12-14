import { expect, it, vi } from 'vitest';
import { paceOf } from './pace.ts';

vi.stubGlobal('window', { desktop: { locale: 'en-GB' } });

const HOUR = 3_600_000;
const now = new Date(2026, 11, 14, 16, 40).getTime();
const window = (
  percent: number,
  minutes: number | undefined,
  left: number
) => ({
  name: 'Window',
  percent,
  minutes,
  resetsAt: now + left * HOUR,
});

it('says where even use would be', () => {
  expect(paceOf(window(10, 300, 2), now)).toEqual({ even: 60, warning: null });
  expect(paceOf(window(100, 300, 2), now)).toEqual({ even: 60, warning: null });
});

it('warns when the limit is full before the reset', () => {
  expect(paceOf(window(96, 300, 2), now).warning).toBe(
    'Too fast: at this pace it is full at about 16:50, 2 hours before the reset'
  );
  expect(paceOf(window(54, 10_080, 115), now).warning).toBe(
    'Too fast: at this pace it is full on Wednesday at about 14:00, 3 days before the reset'
  );
});

it('gives a difference that fits the two times it shows', () => {
  const resetsAt = new Date(2026, 11, 14, 14, 26).getTime();
  const at = (percent: number, hour: number, minute: number) =>
    paceOf(
      { name: 'Window', percent, minutes: 300, resetsAt },
      new Date(2026, 11, 14, hour, minute).getTime()
    ).warning;
  expect(at(88, 12, 29)).toBe(
    'Too fast: at this pace it is full at about 13:00, 1.5 hours before the reset'
  );
  expect(at(96, 13, 35)).toBe(
    'Too fast: at this pace it is full at about 13:50, 36 minutes before the reset'
  );
  expect(at(80, 10, 30)).toMatch(/at about 10:50, 4 hours before/);
  expect(at(70, 11, 0)).toMatch(/at about 11:50, 2.5 hours before/);
});

it('does not warn at once, nor for a few minutes', () => {
  expect(paceOf(window(40, 300, 4.8), now).warning).toBeNull();
  expect(paceOf(window(62, 300, 2), now).warning).toBeNull();
  expect(paceOf(window(0, 300, 2), now).warning).toBeNull();
});

it('says nothing without the length or after the reset', () => {
  const nothing = { even: null, warning: null };
  expect(paceOf(window(90, undefined, 2), now)).toEqual(nothing);
  expect(paceOf(window(90, 300, -1), now)).toEqual(nothing);
  expect(paceOf({ ...window(90, 300, 2), resetsAt: null }, now)).toEqual(
    nothing
  );
});
