import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type {
  AgentKind,
  AskUsage,
  UsageCost,
  UsageRow,
} from '@agent-kit/protocol';
import type { Answer } from './format.ts';

// The totals of what the programs used. Nothing here says what the work was
// about: sessions, answers and files are only known by a hash.

/** A quarter of an hour, so that a day can begin at any zone's midnight. */
export const SLOT_MS = 15 * 60_000;
const DAY_MS = 86_400_000;
export const KEPT_MS = 92 * DAY_MS;

/**
 * Some prices are higher when a request is long. The totals keep requests with
 * more input than each of these apart.
 */
export const LONG = [100_000, 128_000, 200_000, 272_000];

/** With another number everything is read again. */
const VERSION = 1;
const TABLES = ['totals', 'sessions', 'counted', 'files', 'histories'];

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS totals (
    slot INTEGER NOT NULL, kind TEXT NOT NULL, model TEXT NOT NULL,
    speed TEXT NOT NULL, long INTEGER NOT NULL,
    input INTEGER NOT NULL, cached INTEGER NOT NULL, written INTEGER NOT NULL,
    written_hour INTEGER NOT NULL, output INTEGER NOT NULL,
    PRIMARY KEY (slot, kind, model, speed, long)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS sessions (
    slot INTEGER NOT NULL, kind TEXT NOT NULL, id BLOB NOT NULL,
    PRIMARY KEY (slot, kind, id)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS counted (
    id BLOB PRIMARY KEY, slot INTEGER NOT NULL
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS files (
    id BLOB PRIMARY KEY, kind TEXT NOT NULL, version INTEGER NOT NULL,
    size INTEGER NOT NULL, mtime INTEGER NOT NULL, at INTEGER NOT NULL,
    guard BLOB NOT NULL, state TEXT NOT NULL, unread INTEGER
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS histories (
    kind TEXT PRIMARY KEY, read_at INTEGER, complete INTEGER NOT NULL DEFAULT 0,
    problem INTEGER
  ) STRICT;`;

export const hash = (text: string | Uint8Array, bytes = 8) =>
  createHash('sha256').update(text).digest().subarray(0, bytes);

/** How far a file was read. */
export interface FileRow {
  version: number;
  size: number;
  mtime: number;
  /** Everything before this byte is counted. */
  at: number;
  /** A hash of the last bytes before it. Another means it was written anew. */
  guard: Uint8Array;
  state: string;
  /** The time of the first line that could not be read. */
  unread: number | null;
}

type Counts = Pick<
  Answer,
  'input' | 'cached' | 'written' | 'writtenHour' | 'output'
>;
/** Where an answer was added, to correct it when its line comes again. */
export interface Counted extends Counts {
  id: string;
  /** Null when another file has it already. */
  slot: number | null;
  model: string;
  speed: string;
  /** The highest limit of `LONG` that the request is over, or 0. */
  long: number;
}

/** A line of the table. */
export interface Total {
  slot: number;
  kind: AgentKind;
  model: string;
  speed: UsageRow['speed'];
  long: number;
  input: number;
  cached: number;
  written: number;
  written_hour: number;
  output: number;
}

export type Store = ReturnType<typeof openStore>;

export function openStore(path: string) {
  const sql = new DatabaseSync(path, { timeout: 10_000 });
  sql.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  const isOld = () =>
    (sql.prepare('PRAGMA user_version').get() as { user_version: number })
      .user_version !== VERSION;
  if (isOld()) {
    sql.exec('BEGIN IMMEDIATE');
    // The service and the reader can come here at the same time.
    if (isOld()) {
      for (const table of TABLES) sql.exec(`DROP TABLE IF EXISTS ${table}`);
      sql.exec(`${SCHEMA} PRAGMA user_version = ${VERSION};`);
    }
    sql.exec('COMMIT');
  }
  const add = sql.prepare(
    `INSERT INTO totals VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET input = input + excluded.input,
       cached = cached + excluded.cached, written = written + excluded.written,
       written_hour = written_hour + excluded.written_hour,
       output = output + excluded.output`
  );
  const addSession = sql.prepare(
    'INSERT OR IGNORE INTO sessions VALUES (?, ?, ?)'
  );
  const addCounted = sql.prepare('INSERT OR IGNORE INTO counted VALUES (?, ?)');
  const getFile = sql.prepare('SELECT * FROM files WHERE id = ?');
  const putFile = sql.prepare(
    'INSERT OR REPLACE INTO files VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const total = (kind: AgentKind, at: Counted, more: Counts) =>
    add.run(
      at.slot,
      kind,
      at.model,
      at.speed,
      at.long,
      more.input,
      more.cached,
      more.written,
      more.writtenHour,
      more.output
    );

  return {
    /**
     * Adds an answer once. `last` is the one before it in the same file: the
     * same answer comes again there with higher numbers.
     */
    add(
      kind: AgentKind,
      answer: Answer,
      last: Counted | null,
      oldest: number
    ): Counted {
      const key = hash(`${kind}/${answer.key}`);
      const id = key.toString('hex');
      if (last?.id === id) {
        const more = (name: keyof Counts) =>
          Math.max(0, answer[name] - last[name]);
        const added = {
          input: more('input'),
          cached: more('cached'),
          written: more('written'),
          writtenHour: more('writtenHour'),
          output: more('output'),
        };
        if (last.slot !== null && Object.values(added).some(Boolean))
          total(kind, last, added);
        return {
          ...last,
          input: last.input + added.input,
          cached: last.cached + added.cached,
          written: last.written + added.written,
          writtenHour: last.writtenHour + added.writtenHour,
          output: last.output + added.output,
        };
      }
      const slot = Math.floor(answer.at / SLOT_MS);
      const { input, cached, written, writtenHour, output } = answer;
      const context = input + cached + written + writtenHour;
      const counted: Counted = {
        id,
        slot:
          answer.at >= oldest && addCounted.run(key, slot).changes
            ? slot
            : null,
        model: answer.model,
        speed: answer.speed,
        long: Math.max(0, ...LONG.filter((limit) => context > limit)),
        input,
        cached,
        written,
        writtenHour,
        output,
      };
      if (counted.slot !== null) {
        total(kind, counted, counted);
        addSession.run(slot, kind, hash(`${kind}/${answer.session}`));
      }
      return counted;
    },

    file: (id: Uint8Array) => getFile.get(id) as unknown as FileRow | undefined,
    keepFile(id: Uint8Array, kind: AgentKind, f: FileRow) {
      putFile.run(
        id,
        kind,
        f.version,
        f.size,
        f.mtime,
        f.at,
        f.guard,
        f.state,
        f.unread
      );
    },

    /** Runs it as one step: after a crash it happened as a whole or not at all. */
    atOnce(work: () => void) {
      sql.exec('BEGIN IMMEDIATE');
      try {
        work();
        sql.exec('COMMIT');
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },

    /** Everything of this provider was read, apart from what `problem` is about. */
    finished(kind: AgentKind, at: number, problem: number | null) {
      sql
        .prepare(
          `INSERT INTO histories VALUES (?, ?, 1, ?) ON CONFLICT DO UPDATE
           SET read_at = excluded.read_at, complete = 1, problem = excluded.problem`
        )
        .run(kind, at, problem);
    },
    firstUnread: (kind: AgentKind) =>
      (
        sql
          .prepare('SELECT min(unread) AS at FROM files WHERE kind = ?')
          .get(kind) as { at: number | null }
      ).at,

    forget(before: number) {
      const slot = Math.floor(before / SLOT_MS);
      for (const table of ['totals', 'sessions', 'counted'])
        sql.prepare(`DELETE FROM ${table} WHERE slot < ?`).run(slot);
      sql.prepare('DELETE FROM files WHERE mtime < ?').run(before);
    },

    history(kind: AgentKind) {
      const row = sql
        .prepare('SELECT * FROM histories WHERE kind = ?')
        .get(kind) as
        | { read_at: number; complete: number; problem: number | null }
        | undefined;
      const { slot } = sql
        .prepare('SELECT min(slot) AS slot FROM totals WHERE kind = ?')
        .get(kind) as { slot: number | null };
      return {
        readAt: row?.read_at ?? null,
        complete: Boolean(row?.complete),
        problem: row?.problem ?? null,
        from: slot === null ? null : slot * SLOT_MS,
      };
    },
    sessions: (kind: AgentKind, from: number, to: number) =>
      (
        sql
          .prepare(
            `SELECT count(DISTINCT id) AS n FROM sessions
             WHERE slot >= ? AND slot < ? AND kind = ?`
          )
          .get(Math.ceil(from / SLOT_MS), Math.ceil(to / SLOT_MS), kind) as {
          n: number;
        }
      ).n,
    /**
     * The totals of each part of the time, by provider, model and speed. With
     * `costOf` also their cost, which is null when some of it has no price.
     */
    rows(
      kinds: AgentKind[],
      { edges }: Pick<AskUsage, 'edges'>,
      costOf?: (total: Total) => UsageCost | null
    ) {
      const slots = edges.map((edge) => Math.ceil(edge / SLOT_MS));
      const found = new Map<string, UsageRow & { written: number }>();
      let part = 0;
      for (const row of sql
        .prepare(
          'SELECT * FROM totals WHERE slot >= ? AND slot < ? ORDER BY slot'
        )
        .iterate(slots[0]!, slots.at(-1)!) as Iterable<unknown>) {
        const total = row as Total;
        while (total.slot >= slots[part + 1]!) part++;
        const { kind, model, speed } = total;
        if (!kinds.includes(kind)) continue;
        const key = JSON.stringify([part, kind, model, speed]);
        let sum = found.get(key);
        if (!sum) {
          sum = {
            part,
            kind,
            model,
            speed,
            input: 0,
            cached: 0,
            written: 0,
            output: 0,
            ...(costOf && {
              cost: { input: 0, cached: 0, written: 0, output: 0, saved: 0 },
            }),
          };
          found.set(key, sum);
        }
        sum.input += total.input;
        sum.cached += total.cached;
        sum.written += total.written + total.written_hour;
        sum.output += total.output;
        if (!sum.cost || !costOf) continue;
        const more = costOf(total);
        if (more)
          for (const key of Object.keys(more) as (keyof UsageCost)[])
            sum.cost[key] += more[key];
        else sum.cost = null;
      }
      return [...found.values()];
    },
    close: () => sql.close(),
  };
}
