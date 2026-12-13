import { describe, it, expect, beforeEach } from 'bun:test';
import { SqliteStore } from '../sqlite-storage.js';

describe('SqliteStore', () => {
  let store: SqliteStore;

  beforeEach(async () => {
    store = new SqliteStore(':memory:');
    await store.init();
  });

  describe('init', () => {
    it('creates tables without error', async () => {
      const fresh = new SqliteStore(':memory:');
      await fresh.init();
    });

    it('is idempotent', async () => {
      await store.init();
    });
  });

  describe('createSession', () => {
    it('returns a valid session with active status', async () => {
      const session = await store.createSession();
      expect(session.id).toBeDefined();
      expect(session.status).toBe('active');
      expect(session.createdAt).toBeDefined();
    });
  });

  describe('getSession', () => {
    it('retrieves a created session', async () => {
      const created = await store.createSession();
      const fetched = await store.getSession(created.id);
      expect(fetched).toEqual(created);
    });

    it('throws on missing id', async () => {
      expect(
        store.getSession('00000000-0000-0000-0000-000000000000')
      ).rejects.toThrow('Session not found');
    });
  });

  describe('listSessions', () => {
    it('returns sessions sorted by createdAt desc', async () => {
      const s1 = await store.createSession();
      const s2 = await store.createSession();
      const s3 = await store.createSession();

      const list = await store.listSessions();
      expect(list).toHaveLength(3);
      // Most recent first
      expect(list[0]!.id).toBe(s3.id);
      expect(list[1]!.id).toBe(s2.id);
      expect(list[2]!.id).toBe(s1.id);
    });

    it('returns empty array when no sessions exist', async () => {
      const list = await store.listSessions();
      expect(list).toEqual([]);
    });
  });

  describe('completeSession', () => {
    it('updates status to completed', async () => {
      const session = await store.createSession();
      const completed = await store.completeSession(session.id);
      expect(completed.status).toBe('completed');
      expect(completed.id).toBe(session.id);
    });

    it('throws for non-existent session', async () => {
      expect(
        store.completeSession('00000000-0000-0000-0000-000000000000')
      ).rejects.toThrow('Session not found');
    });
  });

  describe('errorSession', () => {
    it('updates status to error', async () => {
      const session = await store.createSession();
      const errored = await store.errorSession(session.id);
      expect(errored.status).toBe('error');
      expect(errored.id).toBe(session.id);
    });
  });

  describe('appendEvent', () => {
    it('auto-increments index and returns full StoredEvent', async () => {
      const session = await store.createSession();

      const e0 = await store.appendEvent(session.id, {
        type: 'message',
        data: { role: 'user', content: 'hello' },
      });
      expect(e0.index).toBe(0);
      expect(e0.sessionId).toBe(session.id);
      expect(e0.type).toBe('message');
      expect(e0.data).toEqual({ role: 'user', content: 'hello' });

      const e1 = await store.appendEvent(session.id, {
        type: 'message',
        data: { role: 'assistant', content: 'hi' },
      });
      expect(e1.index).toBe(1);
    });
  });

  describe('getEvents', () => {
    it('returns events in order', async () => {
      const session = await store.createSession();

      await store.appendEvent(session.id, {
        type: 'message',
        data: { role: 'user', content: 'first' },
      });
      await store.appendEvent(session.id, {
        type: 'message',
        data: { role: 'assistant', content: 'second' },
      });

      const events = await store.getEvents(session.id);
      expect(events).toHaveLength(2);
      expect(events[0]!.index).toBe(0);
      expect(events[1]!.index).toBe(1);
    });

    it('returns empty array for unknown session', async () => {
      const events = await store.getEvents(
        '00000000-0000-0000-0000-000000000000'
      );
      expect(events).toEqual([]);
    });
  });

  describe('round-trip all event types', () => {
    it('message event', async () => {
      const session = await store.createSession();
      const event = await store.appendEvent(session.id, {
        type: 'message',
        data: { role: 'user', content: 'hello world' },
      });
      const events = await store.getEvents(session.id);
      expect(events[0]).toEqual(event);
    });

    it('thinking event', async () => {
      const session = await store.createSession();
      const event = await store.appendEvent(session.id, {
        type: 'thinking',
        data: { thinking: 'let me consider...' },
      });
      const events = await store.getEvents(session.id);
      expect(events[0]).toEqual(event);
    });

    it('tool_call event', async () => {
      const session = await store.createSession();
      const event = await store.appendEvent(session.id, {
        type: 'tool_call',
        data: { toolName: 'search', args: { query: 'test' } },
      });
      const events = await store.getEvents(session.id);
      expect(events[0]).toEqual(event);
    });

    it('tool_result event', async () => {
      const session = await store.createSession();
      const toolCallId = crypto.randomUUID();
      const event = await store.appendEvent(session.id, {
        type: 'tool_result',
        data: { toolCallId, result: { answer: 42 }, isError: false },
      });
      const events = await store.getEvents(session.id);
      expect(events[0]).toEqual(event);
    });

    it('error event', async () => {
      const session = await store.createSession();
      const event = await store.appendEvent(session.id, {
        type: 'error',
        data: { error: 'something went wrong', subtype: 'validation' },
      });
      const events = await store.getEvents(session.id);
      expect(events[0]).toEqual(event);
    });
  });
});

import { SessionService } from '../session-service.js';

it('isolates interleaved streams and validates native result IDs before writing', async () => {
  const store = new SqliteStore(':memory:');
  const service = new SessionService({ store });
  await service.init();
  const a = await service.createSession(),
    b = await service.createSession();
  const timestamp = new Date().toISOString();
  for (const sessionId of [a.id, b.id]) {
    await service.handleRealtimeEvent({
      sessionId,
      timestamp,
      type: 'message_start',
    });
    await service.handleRealtimeEvent({
      sessionId,
      timestamp,
      type: 'text_delta',
      data: { text: sessionId },
    });
  }
  for (const sessionId of [a.id, b.id]) {
    await service.handleRealtimeEvent({
      sessionId,
      timestamp,
      type: 'message_stop',
    });
    expect((await service.getEvents(sessionId))[0]?.data).toEqual({
      role: 'assistant',
      content: sessionId,
    });
  }
  await expect(
    store.appendEvent(a.id, {
      type: 'tool_result',
      data: { toolCallId: '', result: 'invalid' },
    })
  ).rejects.toThrow();
  await service.handleRealtimeEvent({
    sessionId: a.id,
    timestamp,
    type: 'tool_result',
    data: { toolCallId: 'toolu_123', result: 'ok' },
  });
  expect(await store.getEvents(a.id)).toHaveLength(2);
});
