import { fork } from 'node:child_process';
import { constants, setPriority } from 'node:os';
import { renewPrices } from './prices.ts';
import { scan, type Job, type Progress } from './scan.ts';
import type { ReadHistory } from './index.ts';

// The history is read in a process of its own. It runs only when the computer
// has time, with little memory, and cannot slow down or end the service.

/** More than this it never needs, whatever is in the files. */
const MEMORY_MB = 256;

type FromReader = { progress: Progress } | { failed: string };

export const readInProcess: ReadHistory = (job, tell) => {
  const child = fork(process.argv[1]!, ['read-history'], {
    execArgv: [
      `--max-old-space-size=${MEMORY_MB}`,
      // Cleans up more often, or it holds many pieces that it read already.
      '--max-semi-space-size=4',
    ],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const done = new Promise<void>((resolve, reject) => {
    let failed = '';
    child.on('message', (message) => {
      const said = message as FromReader;
      if ('progress' in said) tell(said.progress);
      else failed = said.failed;
    });
    child.once('error', reject);
    child.once('exit', (code) =>
      code === 0
        ? resolve()
        : reject(new Error(failed || `it ended with ${code}`))
    );
  });
  child.send(job);
  return { done, stop: () => void child.kill() };
};

/** The other side: `agent-kit read-history`. */
export async function readHistory() {
  if (!process.send) throw new Error('Only the service starts this.');
  try {
    setPriority(constants.priority.PRIORITY_LOW);
  } catch {
    // Then it has the usual priority.
  }
  // Without the service nobody waits for it.
  const alone = () => process.exit(1);
  process.once('disconnect', alone);
  const job = await new Promise<Job>((resolve) =>
    process.once('message', (message) => resolve(message as Job))
  );
  const send = (message: FromReader) => process.send?.(message);
  const last = new Map<string, number>();
  try {
    const prices = job.prices && renewPrices(job.prices.path, job.prices.url);
    await scan(job, (progress) => {
      // A few times a second is enough for a person.
      const { kind, done, total } = progress;
      if (done < total && Date.now() - (last.get(kind) ?? 0) < 250) return;
      last.set(kind, Date.now());
      send({ progress });
    });
    await prices;
  } catch (error) {
    // No text of the error: it could name a folder.
    send({ failed: (error as NodeJS.ErrnoException).code ?? 'an error' });
    process.exitCode = 1;
  }
  process.off('disconnect', alone);
  process.disconnect();
}
