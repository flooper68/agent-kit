import { z } from 'zod';

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

export const SessionSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(['active', 'completed', 'error']),
  createdAt: z.string().datetime(),
});

// ---------------------------------------------------------------------------
// Event (base)
// ---------------------------------------------------------------------------

const BaseEventSchema = z.object({
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  index: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
});

// ---------------------------------------------------------------------------
// Message event
// ---------------------------------------------------------------------------

const MessageEventDataSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string(),
});

export const StoredMessageEventSchema = BaseEventSchema.extend({
  type: z.literal('message'),
  data: MessageEventDataSchema,
});

// ---------------------------------------------------------------------------
// Thinking event
// ---------------------------------------------------------------------------

const ThinkingEventDataSchema = z.object({
  thinking: z.string(),
});

export const StoredThinkingEventSchema = BaseEventSchema.extend({
  type: z.literal('thinking'),
  data: ThinkingEventDataSchema,
});

// ---------------------------------------------------------------------------
// Tool call event
// ---------------------------------------------------------------------------

const ToolCallEventDataSchema = z.object({
  toolUseId: z.string().min(1).optional(),
  toolName: z.string(),
  args: z.record(z.unknown()),
});

export const StoredToolCallEventSchema = BaseEventSchema.extend({
  type: z.literal('tool_call'),
  data: ToolCallEventDataSchema,
});

// ---------------------------------------------------------------------------
// Tool result event
// ---------------------------------------------------------------------------

const ToolResultEventDataSchema = z.object({
  toolCallId: z.string().min(1),
  result: z.unknown(),
  isError: z.boolean().optional(),
});

export const StoredToolResultEventSchema = BaseEventSchema.extend({
  type: z.literal('tool_result'),
  data: ToolResultEventDataSchema,
});

// ---------------------------------------------------------------------------
// Error event
// ---------------------------------------------------------------------------

const ErrorEventDataSchema = z.object({
  error: z.string(),
  subtype: z.string().optional(),
});

export const StoredErrorEventSchema = BaseEventSchema.extend({
  type: z.literal('error'),
  data: ErrorEventDataSchema,
});

// ---------------------------------------------------------------------------
// Union
// ---------------------------------------------------------------------------

export const StoredEventSchema = z.discriminatedUnion('type', [
  StoredMessageEventSchema,
  StoredThinkingEventSchema,
  StoredToolCallEventSchema,
  StoredToolResultEventSchema,
  StoredErrorEventSchema,
]);
