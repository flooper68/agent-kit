import { join } from 'node:path';
import {
  asObject,
  count,
  time,
  type Answer,
  type LineFormat,
} from './format.ts';
import { hash } from './store.ts';

/** Since this version there is a record for each answer. */
const RECORDS = 153;

const text = (value: unknown) => (typeof value === 'string' ? value : null);

/** What earlier lines of a file said about the later ones. */
interface Memory {
  /** Only a hash, because this is stored. */
  session?: string;
  /** Written before there were records. */
  old?: boolean;
  model?: string;
  tier?: string;
}

const SPEEDS: Record<string, Answer['speed']> = {
  default: 'standard',
  priority: 'fast',
};

/** Its input has the cache in it, and its output what the model thought. */
function numbers(value: unknown) {
  const usage = asObject(value);
  const all = count(usage?.input_tokens);
  const cached = count(usage?.cached_input_tokens ?? 0);
  const written = count(usage?.cache_write_input_tokens ?? 0);
  const output = count(usage?.output_tokens);
  if (all === null || cached === null || written === null || output === null)
    return null;
  const input = all - cached - written;
  return input < 0 ? null : { input, cached, written, writtenHour: 0, output };
}

/**
 * Codex writes a file for each thread and each helper, and packs old ones. A
 * thread that was forked begins with a copy of the lines before. Records keep
 * the id of the answer. Older files only have running totals: such a total is
 * the same in a copy, and in no other place.
 */
export const codex: LineFormat = {
  kind: 'codex',
  version: 1,
  folders: (home) => [join(home, 'sessions'), join(home, 'archived_sessions')],
  matches: (name) => /\.jsonl(\.zst)?$/.test(name),
  markers: [
    'session_meta',
    'turn_context',
    'thread_settings_applied',
    'token_usage_record',
    'raw_response_completed',
    'token_count',
  ],
  read(line, kept) {
    const memory = kept as Memory;
    const payload = asObject(line.payload);
    if (!payload) return [];
    const kind = line.type === 'event_msg' ? payload.type : line.type;
    const answer = (
      id: unknown,
      usage: unknown,
      rest: Pick<Answer, 'model' | 'speed'>
    ) => {
      const key = text(id);
      const at = time(line.timestamp);
      const found = numbers(usage);
      if (!key || at === null || !found) return null;
      return [
        {
          key,
          at,
          model: rest.model,
          speed: rest.speed,
          session: memory.session ?? '',
          ...found,
        },
      ];
    };
    const speed = SPEEDS[memory.tier ?? ''] ?? 'unknown';
    switch (kind) {
      case 'session_meta': {
        // A copy has the one of the first thread below its own.
        if (memory.session) return [];
        const id = text(payload.session_id) ?? text(payload.id) ?? '';
        memory.session = hash(id).toString('hex');
        const [major, minor] = (text(payload.cli_version) ?? '').split('.');
        memory.old = major === '0' && Number(minor) < RECORDS;
        return [];
      }
      case 'turn_context':
        memory.model = text(payload.model) ?? memory.model;
        return [];
      case 'thread_settings_applied': {
        const settings = asObject(payload.thread_settings);
        memory.model = text(settings?.model) ?? memory.model;
        memory.tier = text(settings?.service_tier) ?? undefined;
        return [];
      }
      case 'token_usage_record': {
        if (memory.old) return [];
        const model = text(payload.model) ?? memory.model ?? '';
        return answer(payload.response_id, payload.usage, {
          model,
          // The settings are only about the model of the thread.
          speed: model === memory.model ? speed : 'unknown',
        });
      }
      case 'raw_response_completed': {
        // A check by another model. Not all of them have a record.
        const model = text(asObject(payload.guardian)?.model);
        if (memory.old || !model || !payload.token_usage) return [];
        return answer(payload.response_id, payload.token_usage, {
          model,
          speed: 'unknown',
        });
      }
      case 'token_count': {
        const info = asObject(payload.info);
        if (!memory.old || !info) return [];
        const total = asObject(info.total_token_usage);
        return answer(
          total && JSON.stringify(Object.entries(total).sort()),
          info.last_token_usage,
          { model: memory.model ?? '', speed: 'unknown' }
        );
      }
      default:
        return [];
    }
  },
};
