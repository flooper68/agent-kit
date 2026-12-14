import type { NewSchedule, When } from '@agent-kit/protocol';
import { UserError } from './common.ts';

/** A schedule is for reminders and not for a loop. */
const LEAST_MINUTES = 5;

/** The first time after `after`. The computer's own clock and time zone count. */
export function nextTime(when: When, after: number): number {
  if (when.kind === 'once') return when.at;
  if (when.kind === 'every') return after + when.minutes * 60_000;
  const [hour, minute] = when.time.split(':').map(Number);
  const day = new Date(after);
  for (let i = 0; i <= 7; i++) {
    const at = new Date(
      day.getFullYear(),
      day.getMonth(),
      day.getDate() + i,
      hour,
      minute
    );
    if (at.getTime() > after && when.days.includes(at.getDay()))
      return at.getTime();
  }
  throw new UserError('Choose at least one day.');
}

/** What came in over HTTP, as a schedule that can be kept. */
export function checkSchedule(input: NewSchedule): NewSchedule {
  const text = String(input.text ?? '').trim();
  if (!text) throw new UserError('The message is empty.');
  return { text, when: checkWhen(input.when), resume: input.resume === true };
}

const checkWhen = (when: When | undefined): When => {
  switch (when?.kind) {
    case 'once':
      if (!(when.at > Date.now() - 60_000))
        throw new UserError('This time has passed.');
      return { kind: 'once', at: when.at };
    case 'every':
      if (!Number.isInteger(when.minutes) || when.minutes < LEAST_MINUTES)
        throw new UserError(`Choose ${LEAST_MINUTES} minutes or more.`);
      return { kind: 'every', minutes: when.minutes };
    case 'days': {
      const days = [0, 1, 2, 3, 4, 5, 6].filter((d) => when.days?.includes(d));
      if (!days.length) throw new UserError('Choose at least one day.');
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(when.time))
        throw new UserError('Write the time as 08:30.');
      return { kind: 'days', days, time: when.time };
    }
    default:
      throw new UserError('Choose when the message is sent.');
  }
};
