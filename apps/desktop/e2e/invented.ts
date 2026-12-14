import type { Harness } from './harness.ts';

// Invented histories of the programs, the same at every run.

const random = (seed: number) => () =>
  (seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32) / 2 ** 32;

/** Dollars for a million: input, from the cache, written to it, output. */
const price = (
  input: number,
  cached: number,
  written: number,
  output: number
) => ({
  input_cost_per_token: input / 1e6,
  cache_read_input_token_cost: cached / 1e6,
  cache_creation_input_token_cost: written / 1e6,
  cache_creation_input_token_cost_above_1hr: (written * 1.6) / 1e6,
  output_cost_per_token: output / 1e6,
  fast: 2,
});
export const PRICES = {
  'anthropic/claude-opus-5-5': price(10, 1, 12, 50),
  'anthropic/claude-sonnet-5-5': price(3, 0.3, 4, 15),
  'anthropic/claude-haiku-5-5': price(1, 0.1, 1.2, 5),
  'openai/gpt-6.3-astra': price(6, 0.6, 0, 30),
  'openai/gpt-6.1-sol': price(2, 0.2, 0, 10),
  'gemini/gemini-4-hydrogen': price(1.5, 0.1, 0, 8),
  'gemini/gemini-4-argon': price(4, 0.2, 0, 20),
};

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

/** One answer of Antigravity. */
export const antigravityAnswer = (
  id: string,
  at: number,
  { size = 1, model = 'gemini-4-hydrogen' } = {}
) => ({
  id,
  at,
  model,
  input: Math.round(40_000 * size),
  cached: Math.round(300_000 * size),
  thought: Math.round(2_000 * size),
  said: Math.round(4_000 * size),
});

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
    const tasks = Array.from({ length: Math.round(answers * next()) }, (_, n) =>
      antigravityAnswer(
        `${seed}-${i}-${n}`,
        day.getTime() + (8 + next() * 12) * 3_600_000,
        {
          size: 0.4 + next(),
          model: next() < 0.7 ? 'gemini-4-hydrogen' : 'gemini-4-argon',
        }
      )
    ).filter(({ at }) => at <= Date.now());
    h.conversation(seed * 1000 + i, tasks);
  }
}
