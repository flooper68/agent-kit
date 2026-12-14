import { totalmem } from 'node:os';
import type { Resources, Use } from '@agent-kit/protocol';
import type { Threads } from '../threads.ts';
import { createProcessReader, type Root } from './processes.ts';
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

export type Programs = ReturnType<Threads['programs']>;

/** Each program once, also the one that all Codex threads share. */
const rootsOf = (programs: Programs): Root[] => [
  ...new Map(
    programs.flatMap(({ id, agent, pid }) =>
      pid ? [[pid, { key: agent === 'codex' ? `codex ${pid}` : id, pid }]] : []
    )
  ).values(),
];
/** There are two for a moment after its settings changed. */
const codexOf = (uses: Record<string, Use>): Use | undefined => {
  const all = Object.entries(uses).flatMap(([key, use]) =>
    key.startsWith('codex ') ? use : []
  );
  const sum = (part: keyof Use) => {
    const known = all.flatMap((use) => use[part] ?? []);
    return known.length ? known.reduce((a, b) => a + b) : undefined;
  };
  return all.length
    ? { processor: sum('processor'), memory: sum('memory') }
    : undefined;
};

/** Measures this machine. */
export function createMeter(): (programs: Programs) => Promise<Measured> {
  const reader = createMachineReader(totalmem());
  const processes = createProcessReader();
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
  return async (programs) => {
    const machine = await reader;
    const disk = async () => {
      if (Date.now() - diskFails < MINUTE) return undefined;
      return machine.disk().catch(() => {
        diskFails = Date.now();
        return undefined;
      });
    };
    const [uses, memory, space, charge] = await Promise.all([
      processes(rootsOf(programs), OLD_MS).catch(() => undefined),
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
      threads:
        uses &&
        Object.fromEntries(
          Object.entries(uses).filter(([key]) => !key.startsWith('codex '))
        ),
      codex: uses && codexOf(uses),
    };
  };
}

export function createResources(deps: {
  measure: (programs: Programs) => Promise<Measured>;
  programs: () => Programs;
}) {
  let last: { at: number; answer: Promise<Measured> } | null = null;
  let keep = 0;
  return async (): Promise<Resources> => {
    if (!last || Date.now() - last.at >= keep) {
      last = { at: Date.now(), answer: deps.measure(deps.programs()) };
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
    const measured = await last.answer;
    const idle = deps.programs().filter((program) => !program.busy);
    return { ...measured, idle: idle.map(({ id }) => id) };
  };
}
