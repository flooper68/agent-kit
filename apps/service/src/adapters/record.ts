import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Writes an agent's raw messages to the folder in AGENT_KIT_RECORD, one JSON
 * object per line. `scripts/fixture.ts` turns a recording into a test fixture.
 */
export function createRecorder(agent: string, threadId: string) {
  const folder = process.env.AGENT_KIT_RECORD;
  if (!folder) return () => {};
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, `${agent}-${threadId}.jsonl`);
  return (message: unknown) =>
    appendFileSync(path, `${JSON.stringify(message)}\n`, { mode: 0o600 });
}
