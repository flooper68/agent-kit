import {
  query,
  type Options,
  type SDKMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { match } from 'ts-pattern';
import type { RealtimeEvent, RealtimeEventHandler } from './types.js';

export interface ClaudeSdkProviderOptions {
  prompt: string;
  sessionId: string;
  sdkOptions?: Options;
  onEvent: RealtimeEventHandler;
}

// Tracks active content blocks between content_block_start and content_block_stop.
// Every content block must be registered here so we can detect unexpected stop events.
//
// - tool_result stores extra fields (result, isError) because server-side tool results
//   (web_search, code_execution, etc.) arrive fully formed in content_block_start
//   with no deltas — we buffer the data here and emit it on stop.
// - noop is used for blocks we don't need to act on at stop time (container_upload,
//   compaction) but still track to preserve the "every block must be registered" invariant.
type BlockTracker =
  | { type: 'text' }
  | { type: 'thinking' }
  | { type: 'tool_use'; toolUseId: string }
  | {
      type: 'tool_result';
      toolUseId: string;
      result: unknown;
      isError?: boolean;
    }
  | { type: 'noop' };

export class ClaudeSdkProvider {
  private options: ClaudeSdkProviderOptions;
  // Maps content block index → tracker. The streaming API uses numeric indices to
  // correlate start/delta/stop events for the same block. We need this map because:
  // 1. content_block_delta only carries an index, not a type — we look up the block
  //    to know where to route it (e.g. input_json_delta → which toolUseId).
  // 2. Server-side tool results arrive fully formed at start but we emit on stop —
  //    we buffer the result data here between those two events.
  // 3. content_block_stop needs to know the block type to emit the right closing event.
  // 4. An untracked stop event means a bug — we throw to catch it early.
  private blocks = new Map<number, BlockTracker>();

  constructor(options: ClaudeSdkProviderOptions) {
    this.options = options;
  }

  async run(): Promise<void> {
    const { prompt, sdkOptions } = this.options;

    await this.emit({
      type: 'user_message',
      data: { content: prompt },
    });

    const stream = query({
      prompt,
      options: {
        ...sdkOptions,
        includePartialMessages: true,
      },
    });

    for await (const message of stream) {
      await match(message)
        // Full assistant message — content is already consumed via stream_event deltas.
        // However, the message may carry an `error` field for API-level errors (rate_limit,
        // billing_error, auth failure, max_output_tokens, etc.). These are transient errors
        // that the SDK retries internally, but we surface them for observability.
        .with({ type: 'assistant' }, async (msg) => {
          if (msg.error) {
            await this.emit({
              type: 'session_info',
              data: {
                kind: 'assistant.error',
                detail: { error: msg.error, uuid: msg.uuid },
              },
            });
          }
        })
        // Replayed user messages from session resumption — already processed
        .with({ type: 'user', isReplay: true }, () => {})
        // User messages represent tool execution results fed back to Claude.
        // When tool_use_result is present, the SDK executed a tool and is reporting
        // the output. Not all user messages carry results — some are plain text
        // (e.g. the initial prompt), so we check before emitting.
        // parent_tool_use_id links this result to the original tool_call; it's null
        // for synthetic messages where we fall back to the message uuid.
        .with({ type: 'user' }, async (msg) => {
          if (msg.tool_use_result != null) {
            const toolUseId = msg.parent_tool_use_id ?? (msg.uuid as string);
            await this.emit({
              type: 'tool_result',
              data: {
                toolCallId: toolUseId,
                result: msg.tool_use_result,
              },
            });
          }
        })
        .with({ type: 'result', subtype: 'success' }, async (msg) => {
          await this.emit({
            type: 'session_completed',
            data: {
              durationMs: msg.duration_ms,
              totalCostUsd: msg.total_cost_usd,
            },
          });
          await this.emit({
            type: 'session_info',
            data: {
              kind: 'result.usage',
              detail: {
                numTurns: msg.num_turns,
                durationMs: msg.duration_ms,
                durationApiMs: msg.duration_api_ms,
                totalCostUsd: msg.total_cost_usd,
                usage: msg.usage,
                modelUsage: msg.modelUsage,
              },
            },
          });
        })
        .with({ type: 'result' }, async (msg) => {
          await this.emit({
            type: 'session_error',
            data: {
              error: JSON.stringify(msg),
              subtype: msg.subtype,
            },
          });
          await this.emit({
            type: 'session_info',
            data: {
              kind: 'result.usage',
              detail: {
                numTurns: msg.num_turns,
                durationMs: msg.duration_ms,
                durationApiMs: msg.duration_api_ms,
                totalCostUsd: msg.total_cost_usd,
                usage: msg.usage,
                modelUsage: msg.modelUsage,
              },
            },
          });
        })
        .with({ type: 'stream_event' }, async (msg) => {
          await this.handleStreamEvent(msg);
        })
        // System events: init, status (compacting), hooks, task_notification, etc.
        .with({ type: 'system' }, async (msg) => {
          await this.emit({
            type: 'session_info',
            data: {
              kind: `system.${msg.subtype}`,
              detail: msg as unknown as Record<string, unknown>,
            },
          });
        })
        .with({ type: 'tool_progress' }, async (msg) => {
          await this.emit({
            type: 'tool_progress',
            data: {
              toolUseId: msg.tool_use_id,
              toolName: msg.tool_name,
              elapsedTimeSeconds: msg.elapsed_time_seconds,
            },
          });
        })
        // Auth lifecycle event — not useful for session tracking
        .with({ type: 'auth_status' }, () => {})
        .with({ type: 'prompt_suggestion' }, () => {})
        .with({ type: 'conversation_reset' }, async (msg) => {
          this.blocks.clear();
          await this.emit({
            type: 'session_info',
            data: {
              kind: msg.type,
              detail: {
                trigger: msg.trigger,
                conversationId: msg.new_conversation_id,
              },
            },
          });
        })
        .with({ type: 'rate_limit_event' }, async (msg) => {
          await this.emit({
            type: 'session_info',
            data: { kind: msg.type, detail: { ...msg.rate_limit_info } },
          });
        })
        .with({ type: 'tool_use_summary' }, async (msg) => {
          await this.emit({
            type: 'tool_use_summary',
            data: {
              summary: msg.summary,
              precedingToolUseIds: msg.preceding_tool_use_ids,
            },
          });
        })
        .exhaustive();
    }
  }

  private async handleStreamEvent(
    msg: SDKMessage & { type: 'stream_event' }
  ): Promise<void> {
    await match(msg.event)
      .with({ type: 'message_start' }, () => {
        this.blocks.clear();
      })
      // text/thinking blocks: tracked so content_block_stop can emit the
      // matching message_stop or thinking_stop closing event.
      .with(
        { type: 'content_block_start', content_block: { type: 'text' } },
        async (e) => {
          this.blocks.set(e.index, { type: 'text' });
          await this.emit({ type: 'message_start' });
        }
      )
      .with(
        { type: 'content_block_start', content_block: { type: 'thinking' } },
        async (e) => {
          this.blocks.set(e.index, { type: 'thinking' });
          await this.emit({ type: 'thinking_start' });
        }
      )
      .with(
        {
          type: 'content_block_start',
          content_block: { type: 'redacted_thinking' },
        },
        async (e) => {
          this.blocks.set(e.index, { type: 'thinking' });
          await this.emit({ type: 'thinking_start' });
          await this.emit({
            type: 'thinking_delta',
            data: { thinking: '[redacted]' },
          });
        }
      )
      // tool_use blocks: tracked with toolUseId so input_json_delta can look up
      // which tool call to append args to, and content_block_stop can emit tool_call_stop.
      .with(
        {
          type: 'content_block_start',
          content_block: { type: 'tool_use' },
        },
        async (e) => {
          const cb = e.content_block;
          this.blocks.set(e.index, { type: 'tool_use', toolUseId: cb.id });
          await this.emit({
            type: 'tool_call_start',
            data: { toolUseId: cb.id, toolName: cb.name },
          });
        }
      )
      .with(
        {
          type: 'content_block_start',
          content_block: { type: 'server_tool_use' },
        },
        async (e) => {
          const cb = e.content_block;
          this.blocks.set(e.index, { type: 'tool_use', toolUseId: cb.id });
          await this.emit({
            type: 'tool_call_start',
            data: { toolUseId: cb.id, toolName: cb.name },
          });
        }
      )
      .with(
        {
          type: 'content_block_start',
          content_block: { type: 'mcp_tool_use' },
        },
        async (e) => {
          const cb = e.content_block;
          this.blocks.set(e.index, { type: 'tool_use', toolUseId: cb.id });
          await this.emit({
            type: 'tool_call_start',
            data: { toolUseId: cb.id, toolName: cb.name },
          });
        }
      )
      // Server-side tool results: the full result data arrives in content_block_start
      // (no deltas follow), but we buffer it here and emit on content_block_stop to
      // keep a uniform "emit on stop" pattern. The result and toolUseId must be stored
      // because content_block_stop only carries the block index.
      .with(
        {
          type: 'content_block_start',
          content_block: { type: 'web_search_tool_result' },
        },
        (e) => {
          const cb = e.content_block;
          this.blocks.set(e.index, {
            type: 'tool_result',
            toolUseId: cb.tool_use_id,
            result: cb.content,
          });
        }
      )
      .with(
        {
          type: 'content_block_start',
          content_block: { type: 'web_fetch_tool_result' },
        },
        (e) => {
          const cb = e.content_block;
          this.blocks.set(e.index, {
            type: 'tool_result',
            toolUseId: cb.tool_use_id,
            result: cb.content,
          });
        }
      )
      .with(
        {
          type: 'content_block_start',
          content_block: { type: 'code_execution_tool_result' },
        },
        (e) => {
          const cb = e.content_block;
          this.blocks.set(e.index, {
            type: 'tool_result',
            toolUseId: cb.tool_use_id,
            result: cb.content,
          });
        }
      )
      .with(
        {
          type: 'content_block_start',
          content_block: { type: 'bash_code_execution_tool_result' },
        },
        (e) => {
          const cb = e.content_block;
          this.blocks.set(e.index, {
            type: 'tool_result',
            toolUseId: cb.tool_use_id,
            result: cb.content,
          });
        }
      )
      .with(
        {
          type: 'content_block_start',
          content_block: { type: 'text_editor_code_execution_tool_result' },
        },
        (e) => {
          const cb = e.content_block;
          this.blocks.set(e.index, {
            type: 'tool_result',
            toolUseId: cb.tool_use_id,
            result: cb.content,
          });
        }
      )
      .with(
        {
          type: 'content_block_start',
          content_block: { type: 'tool_search_tool_result' },
        },
        (e) => {
          const cb = e.content_block;
          this.blocks.set(e.index, {
            type: 'tool_result',
            toolUseId: cb.tool_use_id,
            result: cb.content,
          });
        }
      )
      .with(
        {
          type: 'content_block_start',
          content_block: { type: 'mcp_tool_result' },
        },
        (e) => {
          const cb = e.content_block;
          this.blocks.set(e.index, {
            type: 'tool_result',
            toolUseId: cb.tool_use_id,
            result: cb.content,
            isError: cb.is_error || undefined,
          });
        }
      )
      // container_upload/compaction: no action needed on stop, but tracked as 'noop'
      // so content_block_stop doesn't throw for unrecognized block indices.
      .with(
        {
          type: 'content_block_start',
          content_block: { type: 'advisor_tool_result' },
        },
        (e) => {
          this.blocks.set(e.index, {
            type: 'tool_result',
            toolUseId: e.content_block.tool_use_id,
            result: e.content_block.content,
          });
        }
      )
      .with(
        {
          type: 'content_block_start',
          content_block: { type: 'mcp_tool_listing' },
        },
        { type: 'content_block_start', content_block: { type: 'fallback' } },
        async (e) => {
          this.blocks.set(e.index, { type: 'noop' });
          const block = e.content_block;
          await this.emit({
            type: 'session_info',
            data: {
              kind: block.type,
              detail:
                block.type === 'fallback'
                  ? { from: block.from.model, to: block.to.model }
                  : {},
            },
          });
        }
      )
      .with(
        {
          type: 'content_block_start',
          content_block: { type: 'container_upload' },
        },
        async (e) => {
          this.blocks.set(e.index, { type: 'noop' });
          await this.emit({
            type: 'session_info',
            data: {
              kind: 'container_upload',
              detail: { fileId: e.content_block.file_id },
            },
          });
        }
      )
      .with(
        {
          type: 'content_block_start',
          content_block: { type: 'compaction' },
        },
        async (e) => {
          this.blocks.set(e.index, { type: 'noop' });
          await this.emit({
            type: 'session_info',
            data: {
              kind: 'compaction',
              detail: { content: e.content_block.content },
            },
          });
        }
      )
      .with(
        { type: 'content_block_delta', delta: { type: 'text_delta' } },
        async (e) => {
          await this.emit({
            type: 'text_delta',
            data: { text: e.delta.text },
          });
        }
      )
      .with(
        { type: 'content_block_delta', delta: { type: 'thinking_delta' } },
        async (e) => {
          await this.emit({
            type: 'thinking_delta',
            data: { thinking: e.delta.thinking },
          });
        }
      )
      .with(
        { type: 'content_block_delta', delta: { type: 'input_json_delta' } },
        async (e) => {
          const block = this.blocks.get(e.index);
          if (block?.type === 'tool_use') {
            await this.emit({
              type: 'tool_call_args_delta',
              data: {
                toolUseId: block.toolUseId,
                partialJson: e.delta.partial_json,
              },
            });
          }
        }
      )
      // signature_delta: cryptographic signature for response verification
      // compaction_delta: incremental context compression summary (already captured at block start)
      .with(
        { type: 'content_block_delta', delta: { type: 'citations_delta' } },
        async (e) => {
          await this.emit({
            type: 'session_info',
            data: {
              kind: 'citation',
              detail: e.delta.citation as unknown as Record<string, unknown>,
            },
          });
        }
      )
      .with(
        { type: 'content_block_delta', delta: { type: 'signature_delta' } },
        () => {}
      )
      .with(
        { type: 'content_block_delta', delta: { type: 'compaction_delta' } },
        () => {}
      )
      .with({ type: 'content_block_stop' }, async (e) => {
        const block = this.blocks.get(e.index);
        if (!block) {
          throw new Error(
            `content_block_stop for untracked block index ${e.index}`
          );
        }

        this.blocks.delete(e.index);

        await match(block)
          .with({ type: 'text' }, async () => {
            await this.emit({ type: 'message_stop' });
          })
          .with({ type: 'thinking' }, async () => {
            await this.emit({ type: 'thinking_stop' });
          })
          .with({ type: 'tool_use' }, async (b) => {
            await this.emit({
              type: 'tool_call_stop',
              data: { toolUseId: b.toolUseId },
            });
          })
          .with({ type: 'tool_result' }, async (b) => {
            await this.emit({
              type: 'tool_result',
              data: {
                toolCallId: b.toolUseId,
                result: b.result,
                isError: b.isError,
              },
            });
          })
          .with({ type: 'noop' }, () => {})
          .exhaustive();
      })
      // message_delta contains stop_reason and token usage — usage is captured from result instead
      .with({ type: 'message_delta' }, () => {})
      // message_stop signals end of the raw API message — session lifecycle is tracked via result
      .with({ type: 'message_stop' }, () => {})
      .exhaustive();
  }

  private async emit(partial: { type: string; data?: unknown }): Promise<void> {
    const event = {
      ...partial,
      sessionId: this.options.sessionId,
      timestamp: new Date().toISOString(),
    } as RealtimeEvent;
    await this.options.onEvent(event);
  }
}
