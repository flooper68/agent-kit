import { z } from 'zod';

// ---------------------------------------------------------------------------
// Base
// ---------------------------------------------------------------------------

const BaseRealtimeEventSchema = z.object({
  sessionId: z.string().uuid(),
  timestamp: z.string().datetime(),
});

// ---------------------------------------------------------------------------
// Lifecycle events
// ---------------------------------------------------------------------------

export const SessionStartedEventSchema = BaseRealtimeEventSchema.extend({
  type: z.literal('session_started'),
});

export const SessionCompletedEventSchema = BaseRealtimeEventSchema.extend({
  type: z.literal('session_completed'),
  data: z
    .object({
      durationMs: z.number().optional(),
      totalCostUsd: z.number().optional(),
    })
    .optional(),
});

export const SessionErrorEventSchema = BaseRealtimeEventSchema.extend({
  type: z.literal('session_error'),
  data: z.object({
    error: z.string(),
    subtype: z.string().optional(),
  }),
});

// ---------------------------------------------------------------------------
// Message events
// ---------------------------------------------------------------------------

export const UserMessageEventSchema = BaseRealtimeEventSchema.extend({
  type: z.literal('user_message'),
  data: z.object({
    content: z.string(),
  }),
});

export const MessageStartEventSchema = BaseRealtimeEventSchema.extend({
  type: z.literal('message_start'),
});

export const TextDeltaEventSchema = BaseRealtimeEventSchema.extend({
  type: z.literal('text_delta'),
  data: z.object({
    text: z.string(),
  }),
});

export const MessageStopEventSchema = BaseRealtimeEventSchema.extend({
  type: z.literal('message_stop'),
});

// ---------------------------------------------------------------------------
// Thinking events
// ---------------------------------------------------------------------------

export const ThinkingStartEventSchema = BaseRealtimeEventSchema.extend({
  type: z.literal('thinking_start'),
});

export const ThinkingDeltaEventSchema = BaseRealtimeEventSchema.extend({
  type: z.literal('thinking_delta'),
  data: z.object({
    thinking: z.string(),
  }),
});

export const ThinkingStopEventSchema = BaseRealtimeEventSchema.extend({
  type: z.literal('thinking_stop'),
});

// ---------------------------------------------------------------------------
// Tool events
// ---------------------------------------------------------------------------

export const ToolCallStartEventSchema = BaseRealtimeEventSchema.extend({
  type: z.literal('tool_call_start'),
  data: z.object({
    toolUseId: z.string(),
    toolName: z.string(),
  }),
});

export const ToolCallArgsDeltaEventSchema = BaseRealtimeEventSchema.extend({
  type: z.literal('tool_call_args_delta'),
  data: z.object({
    toolUseId: z.string(),
    partialJson: z.string(),
  }),
});

export const ToolCallStopEventSchema = BaseRealtimeEventSchema.extend({
  type: z.literal('tool_call_stop'),
  data: z.object({
    toolUseId: z.string(),
  }),
});

export const RealtimeToolResultEventSchema = BaseRealtimeEventSchema.extend({
  type: z.literal('tool_result'),
  data: z.object({
    toolCallId: z.string().min(1),
    result: z.unknown(),
    isError: z.boolean().optional(),
  }),
});

// ---------------------------------------------------------------------------
// Progress events
// ---------------------------------------------------------------------------

export const ToolProgressEventSchema = BaseRealtimeEventSchema.extend({
  type: z.literal('tool_progress'),
  data: z.object({
    toolUseId: z.string(),
    toolName: z.string(),
    elapsedTimeSeconds: z.number(),
  }),
});

export const ToolUseSummaryEventSchema = BaseRealtimeEventSchema.extend({
  type: z.literal('tool_use_summary'),
  data: z.object({
    summary: z.string(),
    precedingToolUseIds: z.array(z.string()),
  }),
});

// ---------------------------------------------------------------------------
// Info events
// ---------------------------------------------------------------------------

export const SessionInfoEventSchema = BaseRealtimeEventSchema.extend({
  type: z.literal('session_info'),
  data: z.object({
    kind: z.string(),
    detail: z.record(z.unknown()).optional(),
  }),
});

// ---------------------------------------------------------------------------
// Union
// ---------------------------------------------------------------------------

export const RealtimeEventSchema = z.discriminatedUnion('type', [
  SessionStartedEventSchema,
  SessionCompletedEventSchema,
  SessionErrorEventSchema,
  UserMessageEventSchema,
  MessageStartEventSchema,
  TextDeltaEventSchema,
  MessageStopEventSchema,
  ThinkingStartEventSchema,
  ThinkingDeltaEventSchema,
  ThinkingStopEventSchema,
  ToolCallStartEventSchema,
  ToolCallArgsDeltaEventSchema,
  ToolCallStopEventSchema,
  RealtimeToolResultEventSchema,
  ToolProgressEventSchema,
  ToolUseSummaryEventSchema,
  SessionInfoEventSchema,
]);
