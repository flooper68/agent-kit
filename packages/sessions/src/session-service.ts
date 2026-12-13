import { match } from 'ts-pattern';
import type {
  Session,
  StoredEvent,
  SessionStore,
  RealtimeEvent,
  RealtimeEventHandler,
} from './types.js';

export interface SessionServiceOptions {
  store: SessionStore;
  onRealtimeEvent?: RealtimeEventHandler;
}

export class SessionService {
  private store: SessionStore;
  private onRealtimeEvent?: RealtimeEventHandler;

  private streams = new Map<
    string,
    {
      text: string;
      thinking: string;
      tools: Map<string, { toolName: string; argsJson: string }>;
    }
  >();

  constructor(options: SessionServiceOptions) {
    this.store = options.store;
    this.onRealtimeEvent = options.onRealtimeEvent;
  }

  async init(): Promise<void> {
    await this.store.init();
  }

  async createSession(): Promise<Session> {
    const session = await this.store.createSession();
    await this.forward({
      type: 'session_started',
      sessionId: session.id,
      timestamp: new Date().toISOString(),
    });
    return session;
  }

  async getSession(id: string): Promise<Session> {
    return this.store.getSession(id);
  }

  async listSessions(): Promise<Session[]> {
    return this.store.listSessions();
  }

  async getEvents(sessionId: string): Promise<StoredEvent[]> {
    return this.store.getEvents(sessionId);
  }

  async handleRealtimeEvent(event: RealtimeEvent): Promise<void> {
    const state = this.streams.get(event.sessionId) ?? {
      text: '',
      thinking: '',
      tools: new Map<string, { toolName: string; argsJson: string }>(),
    };
    this.streams.set(event.sessionId, state);
    await match(event)
      .with({ type: 'user_message' }, async (e) => {
        await this.store.appendEvent(e.sessionId, {
          type: 'message',
          data: { role: 'user', content: e.data.content },
        });
      })
      .with({ type: 'message_start' }, () => {
        state.text = '';
      })
      .with({ type: 'text_delta' }, (e) => {
        state.text += e.data.text;
      })
      .with({ type: 'message_stop' }, async (e) => {
        const content = state.text;
        state.text = '';
        if (content) {
          await this.store.appendEvent(e.sessionId, {
            type: 'message',
            data: { role: 'assistant', content: content },
          });
        }
      })
      .with({ type: 'thinking_start' }, () => {
        state.thinking = '';
      })
      .with({ type: 'thinking_delta' }, (e) => {
        state.thinking += e.data.thinking;
      })
      .with({ type: 'thinking_stop' }, async (e) => {
        const content = state.thinking;
        state.thinking = '';
        if (content) {
          await this.store.appendEvent(e.sessionId, {
            type: 'thinking',
            data: { thinking: content },
          });
        }
      })
      .with({ type: 'tool_call_start' }, (e) => {
        state.tools.set(e.data.toolUseId, {
          toolName: e.data.toolName,
          argsJson: '',
        });
      })
      .with({ type: 'tool_call_args_delta' }, (e) => {
        const tool = state.tools.get(e.data.toolUseId);
        if (tool) tool.argsJson += e.data.partialJson;
      })
      .with({ type: 'tool_call_stop' }, async (e) => {
        const tool = state.tools.get(e.data.toolUseId);
        if (!tool) return;
        state.tools.delete(e.data.toolUseId);
        await this.store.appendEvent(e.sessionId, {
          type: 'tool_call',
          data: {
            toolUseId: e.data.toolUseId,
            toolName: tool.toolName,
            args: JSON.parse(tool.argsJson || '{}') as Record<string, unknown>,
          },
        });
      })
      .with({ type: 'tool_result' }, async (e) => {
        await this.store.appendEvent(e.sessionId, {
          type: 'tool_result',
          data: {
            toolCallId: e.data.toolCallId,
            result: e.data.result,
            isError: e.data.isError,
          },
        });
      })
      .with({ type: 'session_error' }, async (e) => {
        await this.store.appendEvent(e.sessionId, {
          type: 'error',
          data: {
            error: e.data.error,
            subtype: e.data.subtype,
          },
        });
        await this.store.errorSession(e.sessionId);
      })
      .with({ type: 'session_completed' }, async (e) => {
        await this.store.completeSession(e.sessionId);
      })
      // Forward only (no persistence, no accumulation)
      .with({ type: 'session_started' }, () => {})
      .with({ type: 'tool_progress' }, () => {})
      .with({ type: 'tool_use_summary' }, () => {})
      .with({ type: 'session_info' }, () => {})
      .exhaustive();

    if (event.type === 'session_completed' || event.type === 'session_error')
      this.streams.delete(event.sessionId);
    await this.forward(event);
  }

  private async forward(event: RealtimeEvent): Promise<void> {
    await this.onRealtimeEvent?.(event);
  }
}
