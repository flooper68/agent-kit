import { join } from 'node:path';
import {
  asObject,
  count,
  time,
  type Answer,
  type LineFormat,
} from './format.ts';

/** The advice of another model, and the summary that makes room. */
const EXTRA = ['advisor_message', 'compaction'];

/**
 * Claude Code writes a file for each session and each helper. An answer stands
 * there once for each of its parts, each time with the numbers so far, and again
 * in the files of sessions that were copied or continued.
 */
export const claude: LineFormat = {
  kind: 'claude',
  version: 1,
  folders: (home) => [join(home, 'projects')],
  matches: (name) => name.endsWith('.jsonl'),
  markers: ['"usage"'],
  read(line) {
    if (line.type !== 'assistant') return [];
    const message = asObject(line.message);
    const usage = asObject(message?.usage);
    // Claude Code writes such an answer itself, for example after an error.
    if (!message || !usage || message.model === '<synthetic>') return [];
    const at = time(line.timestamp);
    const { id, model } = message;
    if (typeof id !== 'string' || typeof model !== 'string' || at === null)
      return null;
    const key = `${id}/${String(line.requestId ?? '')}`;
    const from = asObject(line.forkedFrom)?.sessionId ?? line.sessionId;
    const one = (
      usage: Record<string, unknown>,
      key: string,
      model: string
    ): Answer | null => {
      const cache = asObject(usage.cache_creation);
      const written = count(usage.cache_creation_input_tokens ?? 0);
      const hour = count(cache?.ephemeral_1h_input_tokens ?? 0);
      const input = count(usage.input_tokens);
      const cached = count(usage.cache_read_input_tokens ?? 0);
      const output = count(usage.output_tokens);
      if (
        written === null ||
        hour === null ||
        input === null ||
        cached === null ||
        output === null
      )
        return null;
      const { speed } = usage;
      return {
        key,
        session: String(from ?? ''),
        at,
        model,
        speed: speed === 'fast' || speed === 'standard' ? speed : 'unknown',
        input,
        cached,
        written: Math.max(0, written - hour),
        writtenHour: Math.min(hour, written),
        output,
      };
    };
    const main = one(usage, key, model);
    if (!main) return null;
    // These steps are missing in the sum of the answer. A fallback to another
    // model is in it.
    const steps = Array.isArray(usage.iterations) ? usage.iterations : [];
    const others = steps.flatMap((each: unknown, i) => {
      const step = asObject(each);
      if (!step || !EXTRA.includes(String(step.type))) return [];
      const other = one(
        { speed: usage.speed, ...step },
        `${key}/${i}`,
        typeof step.model === 'string' ? step.model : model
      );
      return other ? [other] : [];
    });
    return [main, ...others];
  },
};
