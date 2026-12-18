import { DatabaseSync } from 'node:sqlite';
import {
  fold,
  type AgentKind,
  type ChannelMessage,
  type Item,
  type ItemContent,
  type PermissionLevel,
  type ProjectNote,
  type Search,
  type Sender,
  type Thread,
} from '@agent-kit/protocol';

/** What the service knows about a thread and the app does not need. */
export interface ThreadSecret {
  sessionId: string | null;
  commands: unknown[] | null;
  /** The thread that gets the final reply in place of the parent: it asked last. */
  asker?: string | null;
  /** From before `background` of the thread itself. */
  background?: boolean;
  /** Who stopped the running turn. */
  stopped?: Sender | null;
  /** The turn continues one that a restart interrupted. It happens once. */
  resumed?: boolean;
  /** On a top thread: turns in its tree since a person last wrote in it. */
  alone?: number;
  /** Threads on other machines that will report to this one. */
  awaits?: string[];
  /** A message waits because the agent was turned off. */
  held?: boolean;
  /** The sender's permission when each held queued item was sent, by item id. */
  heldFrom?: Record<string, PermissionLevel>;
  /** Optional caller-provided delivery id for queued items, by item id. */
  deliveryIds?: Record<string, string>;
  /** Its last turn is done, and the one who asked was not told: more waits. */
  untold?: boolean;
  /** A stop or failure left its waiting messages: they wait for the next one. */
  stands?: boolean;
  /**
   * It was settled, so its scheduled messages go on. Those of a thread that was
   * archived before there was this never did.
   */
  settled?: boolean;
  /** The number of the call that started it. */
  call?: string;
  /**
   * The agents that worked here before: their own conversation, and the order
   * of the last item they knew. `sessionId` is the one of `thread.agent`.
   */
  sessions?: Partial<Record<AgentKind, { sessionId: string; order: number }>>;
  /**
   * The agent changed, and its next turn first gets what was said. `after`:
   * from that item on, or null for all. `shown`: the line in the chat is there.
   */
  handover?: { from: AgentKind; after: number | null; shown?: boolean } | null;
  /** What a restart ended while no turn ran. The agent hears it next time. */
  ended?: string[];
  /** Who gave the title. Missing: the first words, or from before it was kept. */
  titledBy?: 'person' | 'agent';
}

const MIGRATIONS = [
  `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
   CREATE TABLE threads (
     id TEXT PRIMARY KEY, seq INTEGER NOT NULL, data TEXT NOT NULL, secret TEXT NOT NULL
   ) STRICT;
   CREATE INDEX threads_seq ON threads (seq);
   CREATE TABLE deleted_threads (id TEXT PRIMARY KEY, seq INTEGER NOT NULL) STRICT;
   CREATE TABLE items (
     id TEXT PRIMARY KEY,
     thread_id TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
     ord INTEGER NOT NULL, turn INTEGER NOT NULL, state TEXT NOT NULL,
     kind TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL,
     seq INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX items_thread ON items (thread_id, ord);
   CREATE INDEX items_seq ON items (seq);
   CREATE TABLE files (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, mime_type TEXT NOT NULL, size INTEGER NOT NULL
   ) STRICT;
   CREATE TABLE devices (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, last_seen INTEGER
   ) STRICT;`,
  // `device_id` is what the peer uses here, `token` what this machine uses there.
  `DELETE FROM devices;
   CREATE TABLE peers (
     name TEXT PRIMARY KEY, address TEXT NOT NULL, token TEXT NOT NULL,
     device_id TEXT NOT NULL
   ) STRICT;
   CREATE TABLE outbox (
     id TEXT PRIMARY KEY, peer TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL
   ) STRICT;
   CREATE TABLE delivered (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL) STRICT;`,
  // Some threads had a name besides the title. A title that says it stays.
  `UPDATE threads SET data = json_set(data, '$.title', data ->> '$.name')
     WHERE instr(fold(data ->> '$.title'), fold(data ->> '$.name')) = 0;
   UPDATE threads SET data = json_remove(data, '$.name');`,
  // Shared Slack-style channel messages, threads (`reply_to`), and LWW reactions.
  `CREATE TABLE IF NOT EXISTS channel_messages (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL,
     channel_id TEXT NOT NULL,
     reply_to TEXT,
     data TEXT NOT NULL,
     updated_at INTEGER NOT NULL,
     seq INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX IF NOT EXISTS channel_messages_channel ON channel_messages (channel_id, updated_at);
   CREATE INDEX IF NOT EXISTS channel_messages_project ON channel_messages (project_id);
   CREATE INDEX IF NOT EXISTS channel_messages_seq ON channel_messages (seq);`,
  // Append-only shared project notes with monotonic tombstones for sync.
  `CREATE TABLE IF NOT EXISTS project_notes (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL,
     data TEXT NOT NULL,
     updated_at INTEGER NOT NULL,
     seq INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX IF NOT EXISTS project_notes_project ON project_notes (project_id, updated_at);
   CREATE INDEX IF NOT EXISTS project_notes_seq ON project_notes (seq);`,
];

const MOST_FOUND = 50;

/** About two lines of text with the words in them, or `size` characters. */
const around = (text: string, words: string, size = 200) => {
  const lead = Math.round(size * 0.3);
  const at = fold(text).indexOf(words);
  const from = at < lead ? 0 : text.lastIndexOf(' ', at - lead + 20) + 1;
  const part = text.slice(
    Math.max(from, at - lead),
    at + words.length + size - lead
  );
  const cut = at + words.length + size - lead < text.length ? '…' : '';
  return `${at < lead ? '' : '…'}${part}${size > 200 ? cut : ''}`.replace(
    /\s+/g,
    ' '
  );
};

type Row = Record<string, string | number | null>;

export type Db = ReturnType<typeof openDb>;

export function openDb(path: string) {
  const sql = new DatabaseSync(path);
  sql.exec(
    'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;'
  );
  sql.function('fold', { deterministic: true }, (text) =>
    fold(String(text ?? ''))
  );
  const version = Number(
    (sql.prepare('PRAGMA user_version').get() as Row).user_version
  );
  if (version > MIGRATIONS.length)
    throw new Error(
      'This data was written by a newer Agent Kit. Update the service on this machine.'
    );
  for (let i = version; i < MIGRATIONS.length; i++)
    sql.exec(`BEGIN; ${MIGRATIONS[i]} PRAGMA user_version = ${i + 1}; COMMIT;`);

  const one = (query: string, ...args: (string | number | null)[]) =>
    sql.prepare(query).get(...args) as Row | undefined;
  const all = (query: string, ...args: (string | number | null)[]) =>
    sql.prepare(query).all(...args) as Row[];
  const run = (query: string, ...args: (string | number | null)[]) =>
    Number(sql.prepare(query).run(...args).changes);

  let seq = Number(
    one(
      `SELECT max(coalesce((SELECT max(seq) FROM threads), 0),
                  coalesce((SELECT max(seq) FROM items), 0),
                  coalesce((SELECT max(seq) FROM deleted_threads), 0),
                  coalesce((SELECT max(seq) FROM channel_messages), 0),
                  coalesce((SELECT max(seq) FROM project_notes), 0)) AS seq`
    )!.seq
  );

  const toChannelMessage = (row: Row): ChannelMessage =>
    JSON.parse(row.data as string) as ChannelMessage;

  const toProjectNote = (row: Row): ProjectNote =>
    JSON.parse(row.data as string) as ProjectNote;

  const toItem = (row: Row): Item => ({
    id: row.id as string,
    threadId: row.thread_id as string,
    order: row.ord as number,
    turn: row.turn as number,
    state: row.state as Item['state'],
    content: JSON.parse(row.content as string) as ItemContent,
    createdAt: row.created_at as number,
    seq: row.seq as number,
  });
  const toThread = (row: Row): Thread => ({
    // Threads from before there were schedules.
    schedules: [],
    ...JSON.parse(row.data as string),
  });

  return {
    one,
    all,
    run,
    /** All of it or nothing. */
    transaction(work: () => void) {
      sql.exec('BEGIN');
      try {
        work();
        sql.exec('COMMIT');
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
    /** The number of the latest stored change on this machine. */
    seq: () => seq,
    close: () => sql.close(),

    getMeta: (key: string) =>
      (one('SELECT value FROM meta WHERE key = ?', key)?.value ?? null) as
        | string
        | null,
    setMeta: (key: string, value: string) =>
      run(
        'INSERT INTO meta VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
        key,
        value
      ),

    /** The entries whose keys begin with this, in the order of the keys. */
    metaWith: (prefix: string) =>
      all(
        'SELECT key, value FROM meta WHERE substr(key, 1, ?) = ? ORDER BY key',
        prefix.length,
        prefix
      ) as { key: string; value: string }[],
    deleteMeta: (key: string) => run('DELETE FROM meta WHERE key = ?', key),

    /** True once for each id, so that nothing is delivered twice. */
    isNew: (id: string) =>
      run('INSERT OR IGNORE INTO delivered VALUES (?, ?)', id, Date.now()) > 0,

    saveThread(thread: Thread, secret: ThreadSecret) {
      thread.seq = ++seq;
      run(
        `INSERT INTO threads VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET seq = excluded.seq, data = excluded.data, secret = excluded.secret`,
        thread.id,
        thread.seq,
        JSON.stringify(thread),
        JSON.stringify(secret)
      );
    },
    loadThreads: () =>
      all('SELECT * FROM threads').map((row) => ({
        thread: toThread(row),
        secret: JSON.parse(row.secret as string) as ThreadSecret,
      })),
    deleteThread(id: string) {
      run('DELETE FROM threads WHERE id = ?', id);
      run('INSERT INTO deleted_threads VALUES (?, ?)', id, ++seq);
      return seq;
    },

    saveItem(item: Item) {
      item.seq = ++seq;
      run(
        `INSERT INTO items VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET ord = excluded.ord, turn = excluded.turn,
           state = excluded.state, content = excluded.content, seq = excluded.seq`,
        item.id,
        item.threadId,
        item.order,
        item.turn,
        item.state,
        item.content.kind,
        JSON.stringify(item.content),
        item.createdAt,
        item.seq
      );
    },
    items: (threadId: string, after = 0) =>
      all(
        'SELECT * FROM items WHERE thread_id = ? AND seq > ? ORDER BY ord',
        threadId,
        after
      ).map(toItem),
    itemsIn: (threadId: string, ...states: Item['state'][]) =>
      all(
        `SELECT * FROM items WHERE thread_id = ? AND state IN (${states.map(() => '?').join()}) ORDER BY ord`,
        threadId,
        ...states
      ).map(toItem),
    item: (id: string) => {
      const row = one('SELECT * FROM items WHERE id = ?', id);
      return row ? toItem(row) : null;
    },
    lastItem: (threadId: string, kind: ItemContent['kind'], turn?: number) => {
      const row = one(
        `SELECT * FROM items WHERE thread_id = ? AND kind = ? AND turn >= ?
         AND json_extract(content, '$.parentCall') IS NULL ORDER BY ord DESC LIMIT 1`,
        threadId,
        kind,
        turn ?? 0
      );
      return row ? toItem(row) : null;
    },
    /** The tool call that the agent gave this id. */
    toolCall: (threadId: string, callId: string) => {
      const row = one(
        `SELECT * FROM items WHERE thread_id = ? AND kind = 'tool'
         AND json_extract(content, '$.callId') = ? ORDER BY ord DESC LIMIT 1`,
        threadId,
        callId
      );
      return row ? toItem(row) : null;
    },
    position: (threadId: string) => {
      const row = one(
        'SELECT max(ord) AS ord, max(turn) AS turn FROM items WHERE thread_id = ?',
        threadId
      )!;
      return { order: Number(row.ord ?? 0), turn: Number(row.turn ?? 0) };
    },

    /** The threads in whose messages these words stand, the latest first. */
    search(words: string): Search {
      const wanted = fold(words.trim());
      if (!wanted) return { found: [] };
      const rows = all(
        // With max(), SQLite takes the other columns from that same row.
        `SELECT thread_id, id, max(created_at) AS at, count(*) AS count,
           json_extract(content, '$.text') AS text
         FROM items
         WHERE kind IN ('user', 'text') AND state != 'queued'
           AND json_extract(content, '$.parentCall') IS NULL
           AND instr(fold(json_extract(content, '$.text')), ?) > 0
         GROUP BY thread_id ORDER BY at DESC LIMIT ${MOST_FOUND + 1}`,
        wanted
      );
      const found = rows.slice(0, MOST_FOUND).map((row) => ({
        threadId: row.thread_id as string,
        itemId: row.id as string,
        text: around((row.text as string).normalize('NFC'), wanted),
        createdAt: row.at as number,
        count: row.count as number,
      }));
      return { found, more: rows.length > MOST_FOUND };
    },

    /** Every message of these threads that has the words, the newest first. */
    searchIn(threadIds: string[], words: string, limit: number, size = 200) {
      const wanted = fold(words.trim());
      if (!wanted || !threadIds.length) return { lines: [], more: false };
      const rows = all(
        `SELECT thread_id, id, kind, created_at, content FROM items
         WHERE thread_id IN (${threadIds.map(() => '?').join()})
           AND kind IN ('user', 'text') AND state NOT IN ('queued', 'cancelled')
           AND json_extract(content, '$.parentCall') IS NULL
           AND instr(fold(json_extract(content, '$.text')), ?) > 0
         ORDER BY created_at DESC, ord DESC LIMIT ${limit + 1}`,
        ...threadIds,
        wanted
      );
      const lines = rows.slice(0, limit).map((row) => {
        const content = JSON.parse(row.content as string) as ItemContent;
        const text = 'text' in content ? content.text : '';
        return {
          threadId: row.thread_id as string,
          itemId: row.id as string,
          content,
          text: around(text.normalize('NFC'), wanted, size),
          createdAt: row.created_at as number,
        };
      });
      return { lines, more: rows.length > limit };
    },

    saveChannelMessage(message: ChannelMessage) {
      const next = ++seq;
      run(
        `INSERT INTO channel_messages VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           project_id = excluded.project_id,
           channel_id = excluded.channel_id,
           reply_to = excluded.reply_to,
           data = excluded.data,
           updated_at = excluded.updated_at,
           seq = excluded.seq`,
        message.id,
        message.projectId,
        message.channelId,
        message.replyTo ?? null,
        JSON.stringify(message),
        message.updatedAt,
        next
      );
      return next;
    },
    channelMessage: (id: string): ChannelMessage | null => {
      const row = one('SELECT data FROM channel_messages WHERE id = ?', id);
      return row ? toChannelMessage(row) : null;
    },
    channelMessages: (channelId: string): ChannelMessage[] =>
      all(
        'SELECT data FROM channel_messages WHERE channel_id = ? ORDER BY updated_at ASC, id ASC',
        channelId
      )
        .map(toChannelMessage)
        .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)),
    projectChannelMessages: (projectId: string): ChannelMessage[] =>
      all(
        'SELECT data FROM channel_messages WHERE project_id = ? ORDER BY updated_at ASC, id ASC',
        projectId
      )
        .map(toChannelMessage)
        .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)),
    deleteProjectChannelMessages: (projectId: string) =>
      run('DELETE FROM channel_messages WHERE project_id = ?', projectId),
    deleteChannelMessages: (channelId: string) =>
      run('DELETE FROM channel_messages WHERE channel_id = ?', channelId),

    saveProjectNote(note: ProjectNote) {
      const next = ++seq;
      const updatedAt = note.removedAt ?? note.at;
      run(
        `INSERT INTO project_notes VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           project_id = excluded.project_id,
           data = excluded.data,
           updated_at = excluded.updated_at,
           seq = excluded.seq`,
        note.id,
        note.projectId,
        JSON.stringify(note),
        updatedAt,
        next
      );
      return next;
    },
    projectNote: (id: string): ProjectNote | null => {
      const row = one('SELECT data FROM project_notes WHERE id = ?', id);
      return row ? toProjectNote(row) : null;
    },
    projectNotes: (projectId: string): ProjectNote[] =>
      all(
        'SELECT data FROM project_notes WHERE project_id = ? ORDER BY updated_at DESC, id DESC',
        projectId
      )
        .map(toProjectNote)
        .sort((a, b) => b.at - a.at || b.id.localeCompare(a.id)),
    deleteProjectNotes: (projectId: string) =>
      run('DELETE FROM project_notes WHERE project_id = ?', projectId),

    /** Everything stored after change number `after`, oldest first. */
    changesAfter: (after: number) => ({
      threads: all(
        'SELECT * FROM threads WHERE seq > ? ORDER BY seq',
        after
      ).map(toThread),
      items: all('SELECT * FROM items WHERE seq > ? ORDER BY seq', after).map(
        toItem
      ),
      deleted: all(
        'SELECT * FROM deleted_threads WHERE seq > ? ORDER BY seq',
        after
      ).map((row) => ({ id: row.id as string, seq: row.seq as number })),
      channelMessages: all(
        'SELECT data, seq FROM channel_messages WHERE seq > ? ORDER BY seq',
        after
      ).map((row) => ({
        message: toChannelMessage(row),
        seq: row.seq as number,
      })),
      projectNotes: all(
        'SELECT data, seq FROM project_notes WHERE seq > ? ORDER BY seq',
        after
      ).map((row) => ({
        note: toProjectNote(row),
        seq: row.seq as number,
      })),
    }),
  };
}
