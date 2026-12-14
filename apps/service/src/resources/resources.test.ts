import { afterEach, expect, it, vi } from 'vitest';
import type { Resources } from '@agent-kit/protocol';
import { control } from '../control.ts';
import { call, home, meter, start, thread, until } from '../harness.ts';
import { createMeter, createResources, type Measured } from './index.ts';
import { driveOf, linuxMemory, macBattery, macMemory } from './machine.ts';

const ask = () => call<Resources>('GET', 'resources');
afterEach(() => void vi.useRealTimers());

it('says which threads have a program open and do not work', async () => {
  const [works, rests] = [await start('wait 60000'), await start('one')];
  await until(rests.id, 'idle');
  expect((await ask()).idle).toEqual([rests.id]);
  expect((await thread(works.id)).startedAt).not.toBeNull();
  await call('PATCH', `threads/${rests.id}`, { archived: true });
  expect((await ask()).idle).toEqual([]);
});

it('does not answer the command, which agents can use', async () => {
  process.env.AGENT_KIT_HOME = home;
  await expect(control('GET', 'resources')).rejects.toThrow(/Only the app/);
  delete process.env.AGENT_KIT_HOME;
});

it('measures only when somebody asks, and once for all who ask', async () => {
  const before = meter.reads;
  await new Promise((r) => setTimeout(r, 50));
  expect(meter.reads).toBe(before);
  meter.numbers = { processor: 12 };
  await Promise.all([ask(), ask()]);
  expect((await ask()).processor).toBe(12);
  expect(meter.reads).toBe(before + 1);
});

it('measures again for the next question, sooner after the first', async () => {
  vi.useFakeTimers();
  const answers: Measured[] = [{}, { processor: 5 }, { processor: 6 }];
  const ask = createResources({
    measure: async () => answers.shift()!,
    programs: () => [],
  });
  const after = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    return (await ask()).processor;
  };
  expect(await after(0)).toBeUndefined();
  expect(await after(1000)).toBeUndefined();
  expect(await after(1000)).toBe(5);
  expect(await after(3000)).toBe(5);
  expect(await after(2000)).toBe(6);
});

it('measures this machine', async () => {
  const { measure } = createMeter();
  expect((await measure([])).processor).toBeUndefined();
  await new Promise((r) => setTimeout(r, 200));
  const { processor, memory, disk } = await measure([]);
  expect(processor).toBeGreaterThanOrEqual(0);
  expect(processor).toBeLessThanOrEqual(100);
  expect(memory!.used).toBeGreaterThan(0);
  expect(memory!.used).toBeLessThanOrEqual(memory!.total);
  expect(disk!.free).toBeLessThan(disk!.total);
});

it('reads the memory that programs need', () => {
  const vmStat = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                     7321.
Pages wired down:                                300.
Pages purgeable:                                  50.
File-backed pages:                              9999.
Anonymous pages:                                 400.
Pages stored in compressor:                     8000.
Pages occupied by compressor:                    150.`;
  const total = 1e9;
  expect(macMemory(vmStat, total)).toEqual({ used: 800 * 16384, total });
  expect(macMemory('something else', total)).toBeUndefined();
  const meminfo =
    'MemTotal:  16000 kB\nMemFree:  1000 kB\nMemAvailable:  12000 kB';
  expect(linuxMemory(meminfo)).toEqual({
    used: 4000 * 1024,
    total: 16000 * 1024,
  });
  expect(linuxMemory('')).toBeUndefined();
});

it('reads the battery of a Mac, if it has one', () => {
  const text = (state: string) =>
    `Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t91%; ${state}; 0:40 remaining present: true`;
  expect(macBattery(text('charging'))).toEqual({ percent: 91, charging: true });
  expect(macBattery(text('discharging'))?.charging).toBe(false);
  expect(macBattery(text('charged'))?.charging).toBe(false);
  expect(macBattery("Now drawing from 'AC Power'")).toBeUndefined();
});

it('finds the Windows drive below a Linux disk', () => {
  const registry = String.raw`
HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Lxss\{1}
    DistributionName    REG_SZ    other
    BasePath    REG_SZ    \\?\C:\Data\other
HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Lxss\{2}
    DistributionName    REG_SZ    Ubuntu
    BasePath    REG_SZ    D:\Linux\{2}`.replaceAll('\n', '\r\n');
  expect(driveOf(registry, 'Ubuntu')).toBe('D');
  expect(driveOf(registry, 'other')).toBe('C');
  expect(driveOf(registry, 'missing')).toBeUndefined();
});
