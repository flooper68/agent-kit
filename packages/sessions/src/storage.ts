import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { SessionSchema, StoredEventSchema } from './schemas/index.js';
import type { Session, StoredEvent, SessionStore } from './types.js';

export class FileStore implements SessionStore {
  private sessionsDir: string;
  private eventsDir: string;

  constructor(private baseDir: string) {
    this.sessionsDir = join(baseDir, 'sessions');
    this.eventsDir = join(baseDir, 'events');
  }

  async init(): Promise<void> {
    await mkdir(this.sessionsDir, { recursive: true });
    await mkdir(this.eventsDir, { recursive: true });
  }

  async createSession(): Promise<Session> {
    const session: Session = {
      id: randomUUID(),
      status: 'active',
      createdAt: new Date().toISOString(),
    };
    const parsed = SessionSchema.parse(session);
    await writeFile(
      join(this.sessionsDir, `${parsed.id}.json`),
      JSON.stringify(parsed, null, 2)
    );
    return parsed;
  }

  async getSession(id: string): Promise<Session> {
    const raw = await readFile(join(this.sessionsDir, `${id}.json`), 'utf-8');
    return SessionSchema.parse(JSON.parse(raw));
  }

  async listSessions(): Promise<Session[]> {
    const files = await readdir(this.sessionsDir);
    const sessions: Session[] = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const raw = await readFile(join(this.sessionsDir, file), 'utf-8');
      sessions.push(SessionSchema.parse(JSON.parse(raw)));
    }
    return sessions.sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }

  async completeSession(id: string): Promise<Session> {
    const session = await this.getSession(id);
    const updated: Session = {
      ...session,
      status: 'completed',
    };
    const parsed = SessionSchema.parse(updated);
    await writeFile(
      join(this.sessionsDir, `${parsed.id}.json`),
      JSON.stringify(parsed, null, 2)
    );
    return parsed;
  }

  async errorSession(id: string): Promise<Session> {
    const session = await this.getSession(id);
    const updated: Session = {
      ...session,
      status: 'error',
    };
    const parsed = SessionSchema.parse(updated);
    await writeFile(
      join(this.sessionsDir, `${parsed.id}.json`),
      JSON.stringify(parsed, null, 2)
    );
    return parsed;
  }

  async appendEvent(
    sessionId: string,
    event: Omit<StoredEvent, 'id' | 'sessionId' | 'index' | 'createdAt'>
  ): Promise<StoredEvent> {
    const eventDir = join(this.eventsDir, sessionId);
    await mkdir(eventDir, { recursive: true });

    const existing = await this.getEvents(sessionId);
    const index = existing.length;

    const full = {
      ...event,
      id: randomUUID(),
      sessionId,
      index,
      createdAt: new Date().toISOString(),
    };
    const parsed = StoredEventSchema.parse(full);
    const filename = String(index).padStart(6, '0') + '.json';
    await writeFile(join(eventDir, filename), JSON.stringify(parsed, null, 2));
    return parsed;
  }

  async getEvents(sessionId: string): Promise<StoredEvent[]> {
    const eventDir = join(this.eventsDir, sessionId);
    let files: string[];
    try {
      files = await readdir(eventDir);
    } catch {
      return [];
    }
    const events: StoredEvent[] = [];
    for (const file of files.sort()) {
      if (!file.endsWith('.json')) continue;
      const raw = await readFile(join(eventDir, file), 'utf-8');
      events.push(StoredEventSchema.parse(JSON.parse(raw)));
    }
    return events;
  }
}
