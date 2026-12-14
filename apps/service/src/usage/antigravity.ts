import { join } from 'node:path';
import { count, type Answer, type DatabaseFormat } from './format.ts';
import { decode, type Message } from './protobuf.ts';

// Antigravity has a database for each conversation, with messages in it that
// have numbers instead of names. `gen_metadata` says which model answered, and
// `steps` when. Both have what the answer used.

/** Not one of them is nearly as long. */
const LONGEST = 4_000_000;

/** Throws when something stands there that is not of this kind. */
const bytes = (message: Message | null, field: number) => {
  const value = message?.get(field)?.at(-1) ?? null;
  if (typeof value === 'number') throw new Error('a number');
  return value;
};
const open = (value: unknown) => {
  const message = value instanceof Uint8Array ? decode(value) : null;
  if (!message) throw new Error('not a message');
  return message;
};
const inside = (message: Message | null, field: number) => {
  const value = bytes(message, field);
  return value && open(value);
};
const text = (message: Message | null, field: number) => {
  const value = bytes(message, field);
  return value ? Buffer.from(value).toString('utf8') : '';
};
/** A number that is 0 is left out. */
const number = (message: Message, field: number) =>
  count(message.get(field)?.at(-1) ?? 0);

/** When it was, from seconds and their parts. */
const timeOf = (message: Message | null) => {
  const seconds = message && number(message, 1);
  const parts = message && number(message, 2);
  return seconds && parts !== null ? seconds * 1000 + parts / 1e6 : null;
};

type Used = Pick<Answer, 'input' | 'cached' | 'written' | 'output'>;
interface Found {
  id: string;
  /** The number of the model, with how much it thinks. */
  model: number;
  used: Used;
}
/** Null when there is nothing to count. */
function usedIn(usage: Message | null): Found | 'unread' | null {
  if (!usage) return null;
  const input = number(usage, 2);
  const output = number(usage, 3);
  const written = number(usage, 4);
  const cached = number(usage, 5);
  const thought = number(usage, 9);
  const said = number(usage, 10);
  const model = number(usage, 1);
  const id = text(usage, 11);
  if ([input, output, written, cached, thought, said].every((n) => n === 0))
    // After an error there is no answer.
    return id ? 'unread' : null;
  if (
    !id ||
    model === null ||
    input === null ||
    output === null ||
    written === null ||
    cached === null ||
    thought === null ||
    said === null ||
    output !== thought + said
  )
    return 'unread';
  return { id, model, used: { input, cached, written, output } };
}

export const antigravity: DatabaseFormat = {
  kind: 'antigravity',
  version: 1,
  folders: (home) =>
    ['antigravity-cli', 'antigravity'].map((name) =>
      join(home, name, 'conversations')
    ),
  matches: (name) => /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}\.db$/.test(name),
  read(sql, session) {
    let unread = false;
    let waits = false;
    const found = new Map<string, Found & { at: number | null }>();
    const odd = new Set<string>();
    const take = (usage: Message | null, at: number | null) => {
      const one = usedIn(usage);
      if (one === 'unread') unread = true;
      if (!one || one === 'unread') return null;
      const known = found.get(one.id);
      if (!known) found.set(one.id, { ...one, at });
      // The two places say the same, or we do not know what they say.
      else if (JSON.stringify(known.used) !== JSON.stringify(one.used))
        odd.add(one.id);
      else known.at ??= at;
      return one;
    };
    /** Each row as a message. One that is something else is left out. */
    const each = (
      table: string,
      column: string,
      take: (row: Message) => void
    ) => {
      for (const { data } of sql
        .prepare(
          `SELECT CASE WHEN length(${column}) <= ${LONGEST} THEN ${column} END AS data
           FROM ${table} WHERE ${column} IS NOT NULL ORDER BY idx`
        )
        .iterate() as Iterable<{ data: unknown }>)
        try {
          take(open(data));
        } catch {
          unread = true;
        }
    };
    /** Every try to get an answer. The last is the answer itself. */
    const tries = (message: Message, field: number) =>
      (message.get(field) ?? []).map((value) => inside(open(value), 2));

    const models = new Map<string, string>();
    const names = new Map<number, string>();
    each('gen_metadata', 'data', (row) => {
      const generation = open(bytes(row, 1));
      const model = text(generation, 19);
      for (const usage of [inside(generation, 4), ...tries(generation, 17)]) {
        const one = take(usage, null);
        if (!one || !model) continue;
        models.set(one.id, model);
        names.set(one.model, model);
      }
    });
    each('steps', 'metadata', (step) => {
      const usages = [inside(step, 9), ...tries(step, 28)];
      const ended = timeOf(inside(step, 8));
      for (const usage of usages) {
        // Until a step ends its numbers can still grow.
        if (usage && ended === null) waits = true;
        else take(usage, ended);
      }
    });
    const answers: Answer[] = [];
    // An answer without its step is still being written.
    for (const { id, model, used, at } of found.values())
      if (odd.has(id)) unread = true;
      else if (at === null) waits = true;
      else
        answers.push({
          key: id,
          session,
          at,
          model: models.get(id) ?? names.get(model) ?? '',
          speed: 'unknown',
          writtenHour: 0,
          ...used,
        });
    return { answers, unread, open: waits };
  },
};
