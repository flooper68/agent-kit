// Explicit, bounded subscription test. Never part of CI or the fixture runner.
import { nativeTurn } from './session.mjs';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
if (process.argv[2] !== '--approve-four-turns')
  throw new Error('Explicit approval required');
const dir = mkdtempSync(join(tmpdir(), 'ak-continuity-'));
for (const harness of ['Claude Code', 'Codex']) {
  const thread_id = randomUUID();
  const word = 'orbit-' + randomUUID().slice(0, 8);
  let count = 0;
  try {
    for (const body of [
      'Remember this synthetic project code: ' +
        word +
        '. Reply exactly SAVED.',
      'Return only the synthetic project code from my last message.',
    ]) {
      count++;
      const r = await nativeTurn({ dir, job: { thread_id, harness, body } });
      assert.equal(r.body.trim().toLowerCase(), count === 1 ? 'saved' : word);
      console.log({
        harness,
        count,
        input: r.input,
        output: r.output,
        passed: true,
      });
    }
  } catch (e) {
    console.error(
      harness,
      'stopped at turn',
      count,
      e.code ?? e.message.slice(0, 40)
    );
    process.exitCode = 1;
  }
}
