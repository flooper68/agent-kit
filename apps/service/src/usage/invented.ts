import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Only for tests: a conversation as Antigravity writes it, with invented
// numbers in the same places.

type Value = number | string | Fields | Value[];
interface Fields {
  [field: number]: Value | undefined;
}

const varint = (value: number) => {
  const bytes = [];
  let rest = value;
  for (; rest > 127; rest = Math.floor(rest / 128))
    bytes.push(rest % 128 | 128);
  return Buffer.from([...bytes, rest]);
};
function encode(message: Fields): Buffer {
  const one = (field: number, value: Value): Buffer[] => {
    if (Array.isArray(value)) return value.flatMap((v) => one(field, v));
    if (typeof value === 'number')
      // A number that is 0 is left out.
      return value ? [varint(field * 8), varint(value)] : [];
    const data = typeof value === 'string' ? Buffer.from(value) : encode(value);
    return [varint(field * 8 + 2), varint(data.length), data];
  };
  return Buffer.concat(
    Object.entries(message).flatMap(([field, value]) =>
      value === undefined ? [] : one(Number(field), value as Value)
    )
  );
}

export interface Invented {
  id: string;
  /** When it ended, or null while it goes on. */
  at: number | null;
  model?: string;
  input?: number;
  cached?: number;
  written?: number;
  thought?: number;
  said?: number;
  /** More than one when Antigravity had to try again. */
  tries?: Omit<Invented, 'tries' | 'at' | 'model'>[];
  /** Changes a field of the numbers to something else. */
  odd?: Fields;
}

const usage = ({
  id,
  input = 1000,
  cached = 0,
  written = 0,
  thought = 20,
  said = 30,
  odd,
}: Omit<Invented, 'at'>): Fields => ({
  1: 1500,
  2: input,
  3: thought + said,
  4: written,
  5: cached,
  6: 24,
  7: id,
  9: thought,
  10: said,
  11: id,
  12: id,
  ...odd,
});
const time = (at: number): Fields => ({
  1: Math.floor(at / 1000),
  2: (at % 1000) * 1e6,
});

/** Writes it anew. The caller closes it, as Antigravity does at its end. */
export function antigravityFile(path: string, answers: Invented[]) {
  mkdirSync(dirname(path), { recursive: true });
  for (const end of ['', '-wal', '-shm']) rmSync(path + end, { force: true });
  const sql = new DatabaseSync(path);
  sql.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB, size INTEGER);
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);`);
  const add = (...answers: Invented[]) => {
    for (const answer of answers) {
      const { at, model = 'gemini-4-hydrogen', tries = [] } = answer;
      const data = encode({
        1: {
          4: usage(answer),
          17: [...tries, answer].map((each) => ({ 2: usage(each) })),
          19: model,
          21: 'Gemini 4 Hydrogen (Low)',
        },
      });
      sql
        .prepare('INSERT INTO gen_metadata (data, size) VALUES (?, ?)')
        .run(data, data.length);
      const step = sql.prepare(
        'INSERT INTO steps (step_type, metadata) VALUES (?, ?)'
      );
      step.run(14, encode({ 1: time(1_700_000_000_000) }));
      step.run(
        15,
        encode({
          1: time((at ?? Date.now()) - 2000),
          8: at === null ? undefined : time(at),
          9: usage(answer),
          28: tries.map((each) => ({ 2: usage(each) })),
        })
      );
    }
  };
  add(...answers);
  return { sql, add, close: () => sql.close() };
}
