import type { Harness } from './harness.ts';

// Invented histories of the programs, the same at every run.

const random = (seed: number) => () =>
  (seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32) / 2 ** 32;

/** One answer of Claude, with `size` times some usual numbers. */
export const claudeAnswer = (
  id: string,
  at: number,
  { size = 1, model = 'claude-opus-5-5', speed = 'standard' } = {}
) => ({
  type: 'assistant',
  timestamp: new Date(at).toISOString(),
  sessionId: id.split('-')[0],
  requestId: `req_${id}`,
  message: {
    id: `msg_${id}`,
    model,
    usage: {
      input_tokens: Math.round(3_000 * size),
      cache_read_input_tokens: Math.round(1_000_000 * size),
      cache_creation_input_tokens: Math.round(40_000 * size),
      cache_creation: {
        ephemeral_5m_input_tokens: 0,
        ephemeral_1h_input_tokens: Math.round(40_000 * size),
      },
      output_tokens: Math.round(9_000 * size),
      speed,
    },
  },
});

/** Work of some weeks, less on Saturday and Sunday. */
export function claudeDays(h: Harness, days: number, seed = 1) {
  const next = random(seed);
  for (let i = 0; i < days; i++) {
    const day = new Date();
    day.setHours(0, 0, 0, 0);
    day.setDate(day.getDate() - i);
    const free = [0, 6].includes(day.getDay());
    if (free && next() < 0.4) continue;
    const lines = [];
    const answers = Math.round((free ? 4 : 18) * (0.4 + next()));
    for (let n = 0; n < answers; n++) {
      // Today only what is over already.
      const at = day.getTime() + (8 + next() * 12) * 3_600_000;
      if (at > Date.now()) continue;
      const which = next();
      lines.push(
        claudeAnswer(`${seed}s${i}x${n % 3}-${n}`, at, {
          size: 0.3 + next(),
          model:
            which < 0.6
              ? 'claude-opus-5-5'
              : which < 0.85
                ? 'claude-sonnet-5-5'
                : 'claude-haiku-5-5',
          speed: next() < 0.15 ? 'fast' : 'standard',
        })
      );
    }
    h.history('claude', `projects/work/${seed}-${i}.jsonl`, lines);
  }
}
