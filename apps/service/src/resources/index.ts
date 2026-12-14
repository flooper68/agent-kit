import { totalmem } from 'node:os';
import type { Resources } from '@agent-kit/protocol';
import { coreTimes, createMachineReader, readBattery } from './machine.ts';

// What the machine has and uses now. Nothing runs here by itself: every answer
// comes from a question of an app, and is kept for other apps for a moment.

export type Measured = Omit<Resources, 'idle'>;

/** Apps ask every 5 seconds. */
const KEEP_MS = 4000;
/** The first answer is without the processor, so the next one comes earlier. */
const KEEP_FIRST_MS = 1500;
/** A longer time says too little about now. */
const OLD_MS = 15_000;
const MINUTE = 60_000;

/** Keeps a value for a minute. One that cannot be read is not known. */
const slowly = <T>(read: () => Promise<T | undefined>) => {
  let at = -Infinity;
  let value: T | undefined;
  return async () => {
    if (Date.now() - at >= MINUTE) {
      at = Date.now();
      value = await read().catch(() => undefined);
    }
    return value;
  };
};

/** Measures this machine. */
export function createMeter(): () => Promise<Measured> {
  const reader = createMachineReader(totalmem());
  const battery = slowly(readBattery);
  // Looking for the Windows drive again and again would cost too much.
  let diskFails = -Infinity;
  let before: { at: number; busy: number; total: number } | null = null;

  const processor = () => {
    const now = { at: Date.now(), ...coreTimes() };
    const last = before && now.at - before.at < OLD_MS ? before : null;
    before = now;
    return last && now.total > last.total
      ? ((now.busy - last.busy) / (now.total - last.total)) * 100
      : undefined;
  };
  return async () => {
    const machine = await reader;
    const disk = async () => {
      if (Date.now() - diskFails < MINUTE) return undefined;
      return machine.disk().catch(() => {
        diskFails = Date.now();
        return undefined;
      });
    };
    const [memory, space, charge] = await Promise.all([
      machine.memory().catch(() => undefined),
      disk(),
      battery(),
    ]);
    return {
      processor: processor(),
      memory,
      disk: space,
      battery: charge,
      inWindows: machine.inWindows || undefined,
    };
  };
}

export function createResources(deps: {
  measure: () => Promise<Measured>;
  idle: () => string[];
}) {
  let last: { at: number; answer: Promise<Measured> } | null = null;
  let keep = 0;
  return async (): Promise<Resources> => {
    if (!last || Date.now() - last.at >= keep) {
      last = { at: Date.now(), answer: deps.measure() };
      // Until it is there, everybody waits for the same one.
      keep = Infinity;
      const mine = last;
      void mine.answer
        .then(({ processor }) =>
          processor === undefined ? KEEP_FIRST_MS : KEEP_MS
        )
        .catch(() => 0)
        .then((ms) => (keep = ms));
    }
    return { ...(await last.answer), idle: deps.idle() };
  };
}
