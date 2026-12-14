import { readdir, readFile, statfs } from 'node:fs/promises';
import { cpus, homedir, platform, totalmem } from 'node:os';
import { join } from 'node:path';
import type { Resources } from '@agent-kit/protocol';
import { runProgram } from '../system.ts';

// What the whole machine has and uses, as far as it says so to every user.

type Memory = NonNullable<Resources['memory']>;
type Disk = NonNullable<Resources['disk']>;
type Battery = NonNullable<Resources['battery']>;

/** The time of all cores since the machine started. */
export const coreTimes = () => {
  let [busy, total] = [0, 0];
  for (const { times } of cpus()) {
    const all = Object.values(times).reduce((sum, time) => sum + time, 0);
    total += all;
    busy += all - times.idle;
  }
  return { busy, total };
};

/**
 * What programs need, as Activity Monitor counts it: their own memory, wired
 * and compressed. Files that are kept to be faster do not count.
 */
export function macMemory(vmStat: string, total: number): Memory | undefined {
  const size = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1]);
  const pages = (name: string) =>
    Number(new RegExp(`^${name}:\\s+(\\d+)\\.`, 'm').exec(vmStat)?.[1]);
  const used =
    size *
    (pages('Anonymous pages') -
      pages('Pages purgeable') +
      pages('Pages wired down') +
      pages('Pages occupied by compressor'));
  return Number.isFinite(used)
    ? { used: Math.min(used, total), total }
    : undefined;
}

export function linuxMemory(meminfo: string): Memory | undefined {
  const bytes = (name: string) =>
    Number(new RegExp(`^${name}:\\s+(\\d+) kB`, 'm').exec(meminfo)?.[1]) * 1024;
  const total = bytes('MemTotal');
  const used = total - bytes('MemAvailable');
  return Number.isFinite(used) ? { used, total } : undefined;
}

export function macBattery(pmset: string): Battery | undefined {
  const found = /InternalBattery.*?(\d+)%; ([^;]+);/.exec(pmset);
  return found
    ? {
        percent: Number(found[1]),
        charging: ['charging', 'finishing charge'].includes(found[2]!),
      }
    : undefined;
}

const text = (path: string) =>
  readFile(path, 'utf8').then(
    (t) => t.trim(),
    () => ''
  );

async function linuxBattery(): Promise<Battery | undefined> {
  const folder = '/sys/class/power_supply';
  for (const name of await readdir(folder).catch(() => [])) {
    const read = (file: string) => text(join(folder, name, file));
    // A mouse has one too.
    if (
      (await read('type')) !== 'Battery' ||
      (await read('scope')) === 'Device'
    )
      continue;
    const percent = await read('capacity');
    if (percent)
      return {
        percent: Number(percent),
        charging: (await read('status')) === 'Charging',
      };
  }
  return undefined;
}

export const readBattery = async () =>
  platform() === 'darwin'
    ? macBattery((await runProgram('/usr/bin/pmset', ['-g', 'batt'])).output)
    : linuxBattery();

const spaceOf = async (path: string): Promise<Disk> => {
  const { bsize, blocks, bavail } = await statfs(path);
  return { free: bavail * bsize, total: blocks * bsize };
};

/** The drive of a Linux in Windows, from what Windows knows about all of them. */
export function driveOf(registry: string, name: string) {
  for (const part of registry.split(/^HKEY_/m)) {
    const value = (key: string) =>
      new RegExp(`^\\s+${key}\\s+REG_SZ\\s+(.+?)\\s*$`, 'm').exec(part)?.[1];
    if (value('DistributionName') === name)
      return /^(?:\\\\\?\\)?([A-Z]):/i.exec(value('BasePath') ?? '')?.[1];
  }
  return undefined;
}

/** Where the Windows drive below the Linux disk is found. */
async function windowsDrive() {
  const linuxPath = async (path: string) =>
    (await runProgram('wslpath', ['-u', path])).output;
  const root = (await runProgram('wslpath', ['-w', '/'])).output;
  const name = /([^\\]+)\\?$/.exec(root)?.[1];
  const { ok, output } = await runProgram(
    await linuxPath('C:\\Windows\\System32\\reg.exe'),
    ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss', '/s']
  );
  const drive = ok && name && driveOf(output, name);
  if (!drive) throw new Error('The Windows drive is not known.');
  return linuxPath(`${drive}:\\`);
}

/** The pressure on memory as macOS sees it. */
const macPressure = async () => {
  const key = 'kern.memorystatus_vm_pressure_level';
  const { ok, output } = await runProgram('/usr/sbin/sysctl', ['-n', key]);
  return (ok && Number(output)) || undefined;
};

const MINUTE = 60_000;

export function createMachineReader() {
  const mac = platform() === 'darwin';
  const inWindows = mac
    ? Promise.resolve(false)
    : text('/proc/version').then((version) => /microsoft/i.test(version));
  let drive: string | null = null;
  // Looking for the Windows drive again and again would cost too much.
  let failed = -Infinity;
  return {
    inWindows,
    memory: async () =>
      mac
        ? macMemory(
            (await runProgram('/usr/bin/vm_stat', [])).output,
            totalmem()
          )
        : linuxMemory(await text('/proc/meminfo')),
    pressure: async () => (mac ? macPressure() : undefined),
    async disk() {
      const own = await spaceOf(homedir()).catch(() => undefined);
      if (!own || !(await inWindows)) return own;
      if (Date.now() - failed < MINUTE) return undefined;
      try {
        // The Linux disk looks bigger than the drive that it lies on.
        drive ??= await windowsDrive();
        const below = await spaceOf(drive);
        return below.free < own.free ? below : own;
      } catch {
        failed = Date.now();
        return undefined;
      }
    },
  };
}
