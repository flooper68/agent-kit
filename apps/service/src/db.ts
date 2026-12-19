import { DatabaseSync } from 'node:sqlite';
import {
  fold,
  type AgentKind,
  type ChannelMessage,
  type ElasticInstance,
  type ElasticMachine,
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
  // Elastic & Managed Machines: definitions, live/historical instances, session bundles, and usage rollups.
  `CREATE TABLE IF NOT EXISTS elastic_machines (
     id TEXT PRIMARY KEY,
     kind TEXT NOT NULL,
     driver TEXT NOT NULL,
     name TEXT NOT NULL,
     config TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   ) STRICT;
   CREATE TABLE IF NOT EXISTS elastic_instances (
     id TEXT PRIMARY KEY,
     machine_id TEXT NOT NULL REFERENCES elastic_machines (id) ON DELETE CASCADE,
     thread_id TEXT,
     external_id TEXT,
     state TEXT NOT NULL,
     worker_url TEXT,
     ws_url TEXT,
     worker_headers TEXT,
     ws_headers TEXT,
     tls TEXT,
     worker_token TEXT,
     last_acked_seq INTEGER NOT NULL,
     cwd TEXT,
     started_at INTEGER NOT NULL,
     last_active_at INTEGER NOT NULL,
     stopped_at INTEGER,
     error TEXT
   ) STRICT;
   CREATE INDEX IF NOT EXISTS elastic_instances_machine ON elastic_instances (machine_id, started_at);
   CREATE INDEX IF NOT EXISTS elastic_instances_thread ON elastic_instances (thread_id);
   CREATE TABLE IF NOT EXISTS elastic_session_bundles (
     thread_id TEXT PRIMARY KEY,
     machine_id TEXT NOT NULL,
     session_id TEXT NOT NULL,
     cwd TEXT NOT NULL,
     updated_at INTEGER NOT NULL,
     bytes INTEGER NOT NULL,
     bundle BLOB NOT NULL
   ) STRICT;
   CREATE TABLE IF NOT EXISTS elastic_usage (
     id TEXT PRIMARY KEY,
     machine_id TEXT NOT NULL,
     thread_id TEXT,
     instance_id TEXT,
     agent TEXT NOT NULL,
     model TEXT,
     input_tokens INTEGER NOT NULL,
     output_tokens INTEGER NOT NULL,
     cache_read_tokens INTEGER NOT NULL,
     cache_write_tokens INTEGER NOT NULL,
     cost_usd REAL NOT NULL,
     recorded_at INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX IF NOT EXISTS elastic_usage_machine ON elastic_usage (machine_id, recorded_at);`,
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

export interface StoredElasticInstance {
  id: string;
  machineId: string;
  threadId: string | null;
  externalId: string | null;
  state: ElasticInstance['state'];
  workerUrl: string | null;
  wsUrl: string | null;
  workerHeaders: Record<string, string> | null;
  wsHeaders: Record<string, string> | null;
  tls: {
    ca?: string;
    cert?: string;
    key?: string;
    rejectUnauthorized?: boolean;
  } | null;
  workerToken: string | null;
  lastAckedSeq: number;
  cwd: string | null;
  startedAt: number;
  lastActiveAt: number;
  stoppedAt: number | null;
  error: string | null;
}

export interface StoredElasticUsage {
  id: string;
  machineId: string;
  threadId: string | null;
  instanceId: string | null;
  agent: AgentKind;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  recordedAt: number;
}

type Row = Record<string, string | number | Uint8Array | null>;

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

  const one = (
    query: string,
    ...args: (string | number | Uint8Array | null)[]
  ) => sql.prepare(query).get(...args) as Row | undefined;
  const all = (
    query: string,
    ...args: (string | number | Uint8Array | null)[]
  ) => sql.prepare(query).all(...args) as Row[];
  const run = (
    query: string,
    ...args: (string | number | Uint8Array | null)[]
  ) => Number(sql.prepare(query).run(...args).changes);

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

  const toElasticInstance = (row: Row): StoredElasticInstance => ({
    id: row.id as string,
    machineId: row.machine_id as string,
    threadId: (row.thread_id as string | null) ?? null,
    externalId: (row.external_id as string | null) ?? null,
    state: row.state as ElasticInstance['state'],
    workerUrl: (row.worker_url as string | null) ?? null,
    wsUrl: (row.ws_url as string | null) ?? null,
    workerHeaders: row.worker_headers
      ? (JSON.parse(row.worker_headers as string) as Record<string, string>)
      : null,
    wsHeaders: row.ws_headers
      ? (JSON.parse(row.ws_headers as string) as Record<string, string>)
      : null,
    tls: row.tls
      ? (JSON.parse(row.tls as string) as StoredElasticInstance['tls'])
      : null,
    workerToken: (row.worker_token as string | null) ?? null,
    lastAckedSeq: Number(row.last_acked_seq ?? 0),
    cwd: (row.cwd as string | null) ?? null,
    startedAt: Number(row.started_at),
    lastActiveAt: Number(row.last_active_at),
    stoppedAt: row.stopped_at !== null ? Number(row.stopped_at) : null,
    error: (row.error as string | null) ?? null,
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
    thread: (id: string): Thread | null => {
      const row = one('SELECT data FROM threads WHERE id = ?', id);
      return row ? toThread(row) : null;
    },
    threadIdsForElasticMachine: (machineId: string): string[] =>
      all(
        `SELECT id FROM threads
         WHERE json_extract(data, '$.elastic.machineId') = ?
         ORDER BY seq DESC`,
        machineId
      ).map((r) => r.id as string),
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

    // --- Elastic & Managed Machines ---
    elasticMachines: (): ElasticMachine[] =>
      all(
        'SELECT config FROM elastic_machines ORDER BY created_at ASC, id ASC'
      ).map((r) => JSON.parse(r.config as string) as ElasticMachine),
    elasticMachine: (id: string): ElasticMachine | null => {
      const row = one('SELECT config FROM elastic_machines WHERE id = ?', id);
      return row ? (JSON.parse(row.config as string) as ElasticMachine) : null;
    },
    saveElasticMachine(machine: ElasticMachine) {
      run(
        `INSERT INTO elastic_machines VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           kind = excluded.kind,
           driver = excluded.driver,
           name = excluded.name,
           config = excluded.config,
           updated_at = excluded.updated_at`,
        machine.id,
        machine.kind,
        machine.driver,
        machine.name,
        JSON.stringify(machine),
        machine.createdAt,
        machine.updatedAt
      );
    },
    deleteElasticMachine: (id: string) =>
      run('DELETE FROM elastic_machines WHERE id = ?', id),

    elasticInstances: (machineId?: string): StoredElasticInstance[] =>
      (machineId
        ? all(
            'SELECT * FROM elastic_instances WHERE machine_id = ? ORDER BY started_at DESC',
            machineId
          )
        : all('SELECT * FROM elastic_instances ORDER BY started_at DESC')
      ).map(toElasticInstance),
    elasticInstance: (id: string): StoredElasticInstance | null => {
      const row = one('SELECT * FROM elastic_instances WHERE id = ?', id);
      return row ? toElasticInstance(row) : null;
    },
    elasticInstanceForThread: (
      threadId: string
    ): StoredElasticInstance | null => {
      const row = one(
        `SELECT * FROM elastic_instances
         WHERE thread_id = ? AND state NOT IN ('destroyed', 'failed')
         ORDER BY started_at DESC LIMIT 1`,
        threadId
      );
      return row ? toElasticInstance(row) : null;
    },
    elasticInstanceForMachine: (
      machineId: string
    ): StoredElasticInstance | null => {
      const row = one(
        `SELECT * FROM elastic_instances
         WHERE machine_id = ? AND state NOT IN ('destroyed', 'failed')
         ORDER BY started_at DESC LIMIT 1`,
        machineId
      );
      return row ? toElasticInstance(row) : null;
    },
    saveElasticInstance(inst: StoredElasticInstance) {
      run(
        `INSERT INTO elastic_instances VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           thread_id = excluded.thread_id,
           external_id = excluded.external_id,
           state = excluded.state,
           worker_url = excluded.worker_url,
           ws_url = excluded.ws_url,
           worker_headers = excluded.worker_headers,
           ws_headers = excluded.ws_headers,
           tls = excluded.tls,
           worker_token = excluded.worker_token,
           last_acked_seq = excluded.last_acked_seq,
           cwd = excluded.cwd,
           last_active_at = excluded.last_active_at,
           stopped_at = excluded.stopped_at,
           error = excluded.error`,
        inst.id,
        inst.machineId,
        inst.threadId,
        inst.externalId,
        inst.state,
        inst.workerUrl,
        inst.wsUrl,
        inst.workerHeaders ? JSON.stringify(inst.workerHeaders) : null,
        inst.wsHeaders ? JSON.stringify(inst.wsHeaders) : null,
        inst.tls ? JSON.stringify(inst.tls) : null,
        inst.workerToken,
        inst.lastAckedSeq,
        inst.cwd,
        inst.startedAt,
        inst.lastActiveAt,
        inst.stoppedAt,
        inst.error
      );
    },
    deleteElasticInstance: (id: string) =>
      run('DELETE FROM elastic_instances WHERE id = ?', id),
    touchElasticInstance(
      id: string,
      lastActiveAt: number,
      lastAckedSeq?: number
    ) {
      run(
        `UPDATE elastic_instances
         SET last_active_at = ?, last_acked_seq = COALESCE(?, last_acked_seq)
         WHERE id = ? AND state = 'running'`,
        lastActiveAt,
        lastAckedSeq ?? null,
        id
      );
    },

    getSessionBundle: (
      threadId: string
    ): {
      threadId: string;
      machineId: string;
      sessionId: string;
      cwd: string;
      updatedAt: number;
      bytes: number;
      bundle: Buffer;
    } | null => {
      const row = one(
        'SELECT * FROM elastic_session_bundles WHERE thread_id = ?',
        threadId
      );
      if (!row) return null;
      return {
        threadId: row.thread_id as string,
        machineId: row.machine_id as string,
        sessionId: row.session_id as string,
        cwd: row.cwd as string,
        updatedAt: Number(row.updated_at),
        bytes: Number(row.bytes),
        bundle: Buffer.from(row.bundle as Uint8Array),
      };
    },
    saveSessionBundle(entry: {
      threadId: string;
      machineId: string;
      sessionId: string;
      cwd: string;
      bundle: Buffer;
    }) {
      run(
        `INSERT INTO elastic_session_bundles VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (thread_id) DO UPDATE SET
           machine_id = excluded.machine_id,
           session_id = excluded.session_id,
           cwd = excluded.cwd,
           updated_at = excluded.updated_at,
           bytes = excluded.bytes,
           bundle = excluded.bundle`,
        entry.threadId,
        entry.machineId,
        entry.sessionId,
        entry.cwd,
        Date.now(),
        entry.bundle.byteLength,
        new Uint8Array(entry.bundle)
      );
    },
    deleteSessionBundle: (threadId: string) =>
      run('DELETE FROM elastic_session_bundles WHERE thread_id = ?', threadId),

    recordElasticUsage(u: StoredElasticUsage) {
      run(
        `INSERT INTO elastic_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        u.id,
        u.machineId,
        u.threadId,
        u.instanceId,
        u.agent,
        u.model,
        u.inputTokens,
        u.outputTokens,
        u.cacheReadTokens,
        u.cacheWriteTokens,
        u.costUsd,
        u.recordedAt
      );
    },
    elasticUsageSummary(machineId: string, since = 0) {
      const row = one(
        `SELECT
           COUNT(*) AS turns,
           COALESCE(SUM(input_tokens), 0) AS input_tokens,
           COALESCE(SUM(output_tokens), 0) AS output_tokens,
           COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
           COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
           COALESCE(SUM(cost_usd), 0) AS cost_usd
         FROM elastic_usage
         WHERE machine_id = ? AND recorded_at >= ?`,
        machineId,
        since
      );
      return {
        turns: Number(row?.turns ?? 0),
        inputTokens: Number(row?.input_tokens ?? 0),
        outputTokens: Number(row?.output_tokens ?? 0),
        cacheReadTokens: Number(row?.cache_read_tokens ?? 0),
        cacheWriteTokens: Number(row?.cache_write_tokens ?? 0),
        costUsd: Number(row?.cost_usd ?? 0),
      };
    },
    elasticUsageHistory(machineId: string, limit = 100): StoredElasticUsage[] {
      return all(
        'SELECT * FROM elastic_usage WHERE machine_id = ? ORDER BY recorded_at DESC LIMIT ?',
        machineId,
        Math.max(1, Math.min(500, limit))
      ).map((r) => ({
        id: r.id as string,
        machineId: r.machine_id as string,
        threadId: (r.thread_id as string | null) ?? null,
        instanceId: (r.instance_id as string | null) ?? null,
        agent: r.agent as AgentKind,
        model: (r.model as string | null) ?? null,
        inputTokens: Number(r.input_tokens),
        outputTokens: Number(r.output_tokens),
        cacheReadTokens: Number(r.cache_read_tokens),
        cacheWriteTokens: Number(r.cache_write_tokens),
        costUsd: Number(r.cost_usd),
        recordedAt: Number(r.recorded_at),
      }));
    },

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
