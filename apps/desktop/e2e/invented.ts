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

/** The lines of one answer of Codex in a thread. */
export const codexAnswer = (
  id: string,
  at: number,
  { size = 1, model = 'gpt-6.1-sol', tier = 'default' } = {}
) => {
  const line = (type: string, payload: object) => ({
    timestamp: new Date(at).toISOString(),
    type,
    payload,
  });
  return [
    line('event_msg', {
      type: 'thread_settings_applied',
      thread_settings: { model, service_tier: tier },
    }),
    line('turn_context', { model }),
    line('token_usage_record', {
      response_id: `resp_${id}`,
      usage: {
        input_tokens: Math.round(500_000 * size),
        cached_input_tokens: Math.round(450_000 * size),
        cache_write_input_tokens: 0,
        output_tokens: Math.round(8_000 * size),
      },
    }),
  ];
};
export const codexThread = (id: string, lines: unknown[]) => [
  { type: 'session_meta', payload: { id, cli_version: '0.177.4' } },
  ...lines,
];

/** Work of some weeks, less on Saturday and Sunday. */
export function workDays(h: Harness, days: number, seed = 1) {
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
    const turns = Array.from({ length: Math.round(answers * next()) }, (_, n) =>
      codexAnswer(
        `${seed}-${i}-${n}`,
        day.getTime() + (8 + next() * 12) * 3_600_000,
        {
          size: 0.4 + next(),
          model: next() < 0.6 ? 'gpt-6.3-astra' : 'gpt-6.1-sol',
          tier: next() < 0.2 ? 'priority' : 'default',
        }
      )
    ).filter(([first]) => Date.parse(first!.timestamp) <= Date.now());
    h.history(
      'codex',
      `sessions/${seed}-${i}.jsonl`,
      codexThread(`${seed}-${i}`, turns.flat())
    );
  }
}
