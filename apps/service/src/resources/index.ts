import type { Resources, Use } from '@agent-kit/protocol';
import type { Threads } from '../threads.ts';
import { createProcessReader, type Root } from './processes.ts';
import { coreTimes, createMachineReader, readBattery } from './machine.ts';
import { createJudge, type Check, type Short } from './short.ts';

// What the machine has and uses now. Every answer comes from a question of an
// app, and is kept for other apps for a moment. By itself the service only looks
// once a minute whether memory or disk get short.

export type Measured = Omit<Resources, 'idle'>;

/** What a test can write down in the place of a machine. */
export type Invented = Measured & Check;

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

export interface Meter {
  measure(programs: Programs): Promise<Measured>;
  check(): Promise<Check>;
}

/** Measures this machine. */
export function createMeter(): Meter {
  const machine = createMachineReader();
  const processes = createProcessReader();
  const battery = slowly(readBattery);
  let before: { at: number; busy: number; total: number } | null = null;

  const processor = () => {
    const now = { at: Date.now(), ...coreTimes() };
    const last = before && now.at - before.at < OLD_MS ? before : null;
    before = now;
    return last && now.total > last.total
      ? ((now.busy - last.busy) / (now.total - last.total)) * 100
      : undefined;
  };
  const measure = async (programs: Programs): Promise<Measured> => {
    const [uses, memory, disk, charge, inWindows] = await Promise.all([
      processes(rootsOf(programs), OLD_MS).catch(() => undefined),
      machine.memory(),
      machine.disk(),
      battery(),
      machine.inWindows,
    ]);
    return {
      processor: processor(),
      memory,
      disk,
      battery: charge,
      inWindows: inWindows || undefined,
      threads:
        uses &&
        Object.fromEntries(
          Object.entries(uses).filter(([key]) => !key.startsWith('codex '))
        ),
      codex: uses && codexOf(uses),
    };
  };
  const check = async (): Promise<Check> => {
    const [pressure, memory, disk] = await Promise.all([
      machine.pressure(),
      machine.memory(),
      machine.disk(),
    ]);
    return { pressure, memory, disk };
  };
  return { measure, check };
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

/** Looks at memory and disk by itself, and says when their state changes. */
export function watchShort(deps: {
  check: () => Promise<Check>;
  onChange: () => void;
  everyMs?: number;
}) {
  const judge = createJudge();
  let short: Short = [];
  let closed = false;
  const look = async () => {
    const check = await deps.check().catch(() => ({}));
    // A check can outlast close, and what onChange reads may be gone by then.
    if (closed) return;
    const next = judge(check);
    if (next.join() === short.join()) return;
    short = next;
    deps.onChange();
  };
  void look();
  const timer = setInterval(() => void look(), deps.everyMs ?? MINUTE);
  return {
    state: () => short,
    close: () => {
      closed = true;
      clearInterval(timer);
    },
  };
}
