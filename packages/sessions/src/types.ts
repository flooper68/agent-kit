import type { z } from 'zod';
import type {
  SessionSchema,
  StoredMessageEventSchema,
  StoredThinkingEventSchema,
  StoredToolCallEventSchema,
  StoredToolResultEventSchema,
  StoredErrorEventSchema,
  StoredEventSchema,
} from './schemas/stored.js';
import type { RealtimeEventSchema } from './schemas/realtime.js';

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

export type Session = z.infer<typeof SessionSchema>;

// ---------------------------------------------------------------------------
// Stored event types
// ---------------------------------------------------------------------------

export type StoredMessageEvent = z.infer<typeof StoredMessageEventSchema>;
export type StoredThinkingEvent = z.infer<typeof StoredThinkingEventSchema>;
export type StoredToolCallEvent = z.infer<typeof StoredToolCallEventSchema>;
export type StoredToolResultEvent = z.infer<typeof StoredToolResultEventSchema>;
export type StoredErrorEvent = z.infer<typeof StoredErrorEventSchema>;
export type StoredEvent = z.infer<typeof StoredEventSchema>;

// ---------------------------------------------------------------------------
// Realtime event types
// ---------------------------------------------------------------------------

export type RealtimeEvent = z.infer<typeof RealtimeEventSchema>;

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export type RealtimeEventHandler = (
  event: RealtimeEvent
) => void | Promise<void>;

// ---------------------------------------------------------------------------
// Store interface
// ---------------------------------------------------------------------------

export interface SessionStore {
  init(): Promise<void>;
  createSession(): Promise<Session>;
  getSession(id: string): Promise<Session>;
  listSessions(): Promise<Session[]>;
  completeSession(id: string): Promise<Session>;
  errorSession(id: string): Promise<Session>;
  appendEvent(
    sessionId: string,
    event: Omit<StoredEvent, 'id' | 'sessionId' | 'index' | 'createdAt'>
  ): Promise<StoredEvent>;
  getEvents(sessionId: string): Promise<StoredEvent[]>;
}
