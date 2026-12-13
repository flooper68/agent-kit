import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { SessionSchema, StoredEventSchema } from './schemas/index.js';
import type { Session, StoredEvent, SessionStore } from './types.js';

export class SqliteStore implements SessionStore {
  private db: Database;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
  }

  async init(): Promise<void> {
    this.db.exec('PRAGMA journal_mode = WAL;');

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id),
        idx INTEGER NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(session_id, idx)
      );

      CREATE INDEX IF NOT EXISTS idx_events_session ON events(session_id, idx);
    `);
  }

  async createSession(): Promise<Session> {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    this.db
      .prepare('INSERT INTO sessions (id, status, created_at) VALUES (?, ?, ?)')
      .run(id, 'active', createdAt);
    return SessionSchema.parse({ id, status: 'active', createdAt });
  }

  async getSession(id: string): Promise<Session> {
    const row = this.db
      .prepare('SELECT id, status, created_at FROM sessions WHERE id = ?')
      .get(id) as { id: string; status: string; created_at: string } | null;

    if (!row) {
      throw new Error(`Session not found: ${id}`);
    }

    return SessionSchema.parse({
      id: row.id,
      status: row.status,
      createdAt: row.created_at,
    });
  }

  async listSessions(): Promise<Session[]> {
    const rows = this.db
      .prepare(
        'SELECT id, status, created_at FROM sessions ORDER BY created_at DESC, ROWID DESC'
      )
      .all() as Array<{ id: string; status: string; created_at: string }>;

    return rows.map((row) =>
      SessionSchema.parse({
        id: row.id,
        status: row.status,
        createdAt: row.created_at,
      })
    );
  }

  async completeSession(id: string): Promise<Session> {
    await this.getSession(id);
    this.db
      .prepare("UPDATE sessions SET status = 'completed' WHERE id = ?")
      .run(id);
    return this.getSession(id);
  }

  async errorSession(id: string): Promise<Session> {
    await this.getSession(id);
    this.db
      .prepare("UPDATE sessions SET status = 'error' WHERE id = ?")
      .run(id);
    return this.getSession(id);
  }

  async appendEvent(
    sessionId: string,
    event: Omit<StoredEvent, 'id' | 'sessionId' | 'index' | 'createdAt'>
  ): Promise<StoredEvent> {
    const nextIdx = this.db
      .prepare(
        'SELECT COALESCE(MAX(idx), -1) + 1 AS next_idx FROM events WHERE session_id = ?'
      )
      .get(sessionId) as { next_idx: number };

    const id = randomUUID();
    const createdAt = new Date().toISOString();

    const parsed = StoredEventSchema.parse({
      id,
      sessionId,
      index: nextIdx.next_idx,
      type: event.type,
      data: event.data,
      createdAt,
    });
    this.db
      .prepare(
        'INSERT INTO events (id, session_id, idx, type, data, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(
        id,
        sessionId,
        nextIdx.next_idx,
        event.type,
        JSON.stringify(parsed.data),
        createdAt
      );

    return parsed;
  }

  async getEvents(sessionId: string): Promise<StoredEvent[]> {
    const rows = this.db
      .prepare(
        'SELECT id, session_id, idx, type, data, created_at FROM events WHERE session_id = ? ORDER BY idx'
      )
      .all(sessionId) as Array<{
      id: string;
      session_id: string;
      idx: number;
      type: string;
      data: string;
      created_at: string;
    }>;

    return rows.map((row) =>
      StoredEventSchema.parse({
        id: row.id,
        sessionId: row.session_id,
        index: row.idx,
        type: row.type,
        data: JSON.parse(row.data),
        createdAt: row.created_at,
      })
    );
  }
}
