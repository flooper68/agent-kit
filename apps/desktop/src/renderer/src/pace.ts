import type { UsageWindow } from '@agent-kit/protocol';
import { count, dayAndTime } from './words.ts';

const [MINUTE, HOUR, DAY] = [60_000, 3_600_000, 86_400_000];
/** Before this part of a window has passed, its pace says nothing. */
const EARLY = 0.05;
/** Full this close to the reset is even use. */
const CLOSE = 0.05;

const span = (ms: number) =>
  ms >= 2 * DAY
    ? count(Math.round(ms / DAY), 'day')
    : ms >= HOUR
      ? count(Math.round(ms / HOUR), 'hour')
      : count(Math.round(ms / MINUTE), 'minute');

/**
 * Where even use would be now, in percent, and a warning when the limit would be
 * full before its reset. Nothing for a window of which the length is not known.
 */
export function paceOf(
  { percent, minutes, resetsAt }: UsageWindow,
  now = Date.now()
): { even: number | null; warning: string | null } {
  if (!minutes || !resetsAt || resetsAt <= now)
    return { even: null, warning: null };
  const length = minutes * MINUTE;
  const start = resetsAt - length;
  const passed = now - start;
  if (passed < 0) return { even: null, warning: null };
  const even = (passed / length) * 100;
  const full = start + (passed / percent) * 100;
  if (
    percent >= 100 ||
    passed < length * EARLY ||
    resetsAt - full < length * CLOSE
  )
    return { even, warning: null };
  // It is an estimate, so no exact minute.
  const step = length > DAY ? 30 * MINUTE : 10 * MINUTE;
  const about = dayAndTime(Math.ceil(full / step) * step, now)
    .replace(/^today /, '')
    .replace(/\bat /, 'at about ');
  return {
    even,
    warning: `Too fast: at this pace it is full ${about}, ${span(resetsAt - full)} before the reset`,
  };
}
