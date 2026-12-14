import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { expect, it } from 'vitest';
import {
  createProcessReader,
  footprints,
  linuxProcess,
  macProcesses,
  treesOf,
  type Process,
} from './processes.ts';
import { createMeter } from './index.ts';

const SERVICE = 1000;
const process = (
  pid: number,
  parent: number,
  seconds = 0,
  started = 'a'
): Process => ({ pid, parent, seconds, started });

it('reads the listings of both systems', () => {
  expect(
    macProcesses(
      '  703     1   8:59.78 Wed Oct 28 09:21:33 2026    \n12 703 11136:06.12 Fri Nov 27 08:49:58 2026'
    )
  ).toEqual([
    process(703, 1, 539.78, 'Wed Oct 28 09:21:33 2026'),
    process(12, 703, 668_166.12, 'Fri Nov 27 08:49:58 2026'),
  ]);
  expect(
    linuxProcess(
      '42 (a (b) c) S 7 42 42 0 -1 4194560 1 2 3 4 250 50 9 9 20 0 1 0 8123 99 1'
    )
  ).toEqual(process(42, 7, 3, '8123'));
  expect(linuxProcess('')).toBeUndefined();
  expect([
    ...footprints(
      'x [12]: 64-bit    Footprint: 2048 B (16384 bytes per page)\n    phys_footprint: 1 B\ny z [7]: 64-bit    Footprint: 4096 B (16384 bytes per page)\nSummary Footprint: 6144 B'
    ),
  ]).toEqual([
    [12, 2048],
    [7, 4096],
  ]);
});

it('takes everything below a program, and no stranger', () => {
  const all = [
    process(10, SERVICE),
    process(11, 10),
    process(12, 11),
    process(20, 1),
    process(21, 20),
  ];
  const trees = treesOf(
    [
      { key: 'mine', pid: 10 },
      // Its number was given to a program that the service did not start.
      { key: 'gone', pid: 20 },
    ],
    all,
    SERVICE
  );
  expect(trees.get('mine')!.map((p) => p.pid)).toEqual([10, 11, 12]);
  expect(trees.get('gone')).toEqual([]);
});

it('counts the time between two measurements, of the whole machine', async () => {
  let now = 0;
  let all: Process[] = [];
  const read = createProcessReader({
    list: async () => all,
    memory: async (pids) => new Map(pids.map((pid) => [pid, pid * 100])),
    cores: 4,
    service: SERVICE,
    now: () => now,
  });
  const ask = (at: number, ...next: Process[]) => {
    [now, all] = [at, next];
    return read([{ key: 't', pid: 10 }], 15_000);
  };
  expect(await ask(0, process(10, SERVICE, 50), process(11, 10, 7))).toEqual({
    t: { processor: undefined, memory: 2100 },
  });
  // 1 second of the first, 3 of a new one, and another start under an old number.
  const second = await ask(
    5000,
    process(10, SERVICE, 51),
    process(11, 10, 1, 'b'),
    process(12, 10, 3)
  );
  expect(second.t!.processor).toBeCloseTo(25);
  expect(second.t!.memory).toBe(3300);
  // Too long ago to say something about now.
  const third = await ask(30_000, process(10, SERVICE, 90));
  expect(third.t!.processor).toBeUndefined();
  // It ended, and nothing is known any more.
  expect(await ask(35_000)).toEqual({
    t: { processor: undefined, memory: undefined },
  });
});

it('reads the memory less often when that takes long', async () => {
  let now = 0;
  let reads = 0;
  const read = createProcessReader({
    list: async () => [process(10, SERVICE)],
    memory: async () => {
      reads++;
      now += 1000;
      return new Map([[10, reads]]);
    },
    cores: 4,
    service: SERVICE,
    now: () => now,
  });
  const ask = async (at: number) => {
    now = at;
    return (await read([{ key: 't', pid: 10 }], 15_000)).t!.memory;
  };
  expect(await ask(0)).toBe(1);
  expect(await ask(5000)).toBe(1);
  expect(await ask(20_000)).toBe(1);
  expect(await ask(21_000)).toBe(2);
});

it('measures real programs', async () => {
  // Holds 200 MB, and a program below it keeps one core busy.
  const code = `
    const held = Buffer.alloc(200e6, 1);
    require('node:child_process').spawn(process.execPath, ['-e', 'for (;;);']);
    process.stdin.on('end', () => process.exit()).resume();
    process.on('exit', () => held[0]);
    setInterval(() => {}, 1000);`;
  const child = spawn(globalThis.process.execPath, ['-e', code], {
    detached: true,
  });
  try {
    const { measure } = createMeter();
    const ask = () =>
      measure([{ id: 't_1', agent: 'claude', busy: true, pid: child.pid }]);
    await new Promise((r) => setTimeout(r, 700));
    await ask();
    await new Promise((r) => setTimeout(r, 1000));
    const { threads, codex } = await ask();
    const { processor, memory } = threads!.t_1!;
    const cores = (processor! / 100) * availableParallelism();
    expect(cores).toBeGreaterThan(0.5);
    expect(cores).toBeLessThan(1.5);
    expect(memory).toBeGreaterThan(200e6);
    expect(memory).toBeLessThan(400e6);
    expect(codex).toBeUndefined();
  } finally {
    globalThis.process.kill(-child.pid!, 'SIGKILL');
  }
});
