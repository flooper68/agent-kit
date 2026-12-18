import type {
  AgentInfo,
  AgentKind,
  Command,
  ContextDetail,
  ContextUse,
  Limit,
  McpApp,
  McpAppResource,
  McpAppToolInfo,
  McpAppToolResult,
  Outcome,
  PermissionLevel,
  Question,
  ProviderSettings,
  RequestAnswer,
  SessionSetup,
  SignIn,
  Task,
} from '@agent-kit/protocol';

export interface UserInput {
  text: string;
  images: { path: string; mimeType: string }[];
  /** Shorten the conversation before this message. Only for a new turn. */
  compactFirst?: boolean;
}

/** How the agent's program is started here: the owner's settings. */
export interface Setup
  extends Pick<
    ProviderSettings,
    | 'path'
    | 'home'
    | 'usage'
    | 'compactAfter'
    | 'signIn'
    | 'project'
    | 'location'
  > {
  args: string[];
  env: Record<string, string>;
  key: string | null;
  /** Counts changes of the account or the version. Both need a new start. */
  start?: number;
}

/** Why a sign-in ended. Null: it worked. */
export type SignInEnd = Exclude<SignIn['problem'], undefined> | null;

export interface SignInEvents {
  /** The page to open, and with Codex the code to type there. */
  link(link: { url: string; code?: string }): void;
  /** The code was wrong, and the program waits for another one. */
  refused(): void;
  ended(why: SignInEnd): void;
}

export interface SignInRun {
  /** Gives the code that the page showed. Missing where none is needed. */
  finish?(code: string): void;
  /** Ends the program. Nothing is said after it. */
  cancel(): void;
}

export interface SessionConfig {
  threadId: string;
  folder: string;
  model: string | null;
  effort: string | null;
  /** Always said, so that the agent's own setting does not count. */
  fast: boolean;
  /** Claude: the window it compacts at, in place of the provider's setting. */
  compactAt?: number | null;
  permission: PermissionLevel;
  instructions: string | null;
  /** The agent's own id for this conversation, to continue it. */
  sessionId: string | null;
  /** Where the files of messages are. The agent reads them without asking. */
  attachments?: string;
  /** The agent tools, reachable with a token that belongs to this session only. */
  tools: { url: string; token: string } | null;
  /** For the log of the service. Nothing of the conversation goes there. */
  log?: (line: string) => void;
}

/** One stream of events, the same for every agent. */
export type AgentEvent =
  | { type: 'session'; sessionId: string | null }
  /** Only for a turn the agent starts by itself, such as after background work. */
  | { type: 'turn_started' }
  | {
      type: 'turn_ended';
      outcome: Outcome;
      error?: string;
    }
  | { type: 'text_delta'; id: string; text: string; parentCall?: string }
  | { type: 'reasoning_delta'; id: string; text: string; parentCall?: string }
  /** The complete text of a block. Creates it when nothing was streamed. */
  | {
      type: 'text_ended';
      id: string;
      kind: 'text' | 'reasoning';
      text?: string;
      parentCall?: string;
    }
  | {
      type: 'tool_started';
      callId: string;
      name: string;
      input: Record<string, unknown>;
      parentCall?: string;
      /** True when the agent explicitly reported viewing an image (e.g. Codex imageView). */
      viewedImage?: boolean;
      /** Interactive MCP App metadata when the tool exposes a `ui://` widget. */
      mcpApp?: McpApp;
    }
  | {
      type: 'tool_updated';
      callId: string;
      input?: Record<string, unknown>;
      output?: string;
    }
  | {
      type: 'tool_ended';
      callId: string;
      output?: string;
      isError: boolean;
      /** True when the tool result contained an image viewed by the agent. */
      viewedImage?: boolean;
      /** Interactive MCP App metadata resolved from the tool descriptor or result. */
      mcpApp?: McpApp;
    }
  | {
      type: 'request';
      requestId: string;
      content:
        | {
            kind: 'approval';
            title: string;
            tool: string;
            input: Record<string, unknown>;
            reason?: string;
            callId?: string;
          }
        | { kind: 'question'; questions: Question[] };
    }
  /** The agent withdrew a request or answered it elsewhere. */
  | { type: 'request_resolved'; requestId: string }
  | { type: 'usage'; usage: ContextUse }
  | { type: 'limit'; limit: Limit | null }
  | { type: 'commands'; commands: Command[] }
  /** What the session has: servers, skills, plugins, instruction files. */
  | { type: 'setup'; setup: SessionSetup }
  | { type: 'notice'; text: string }
  /**
   * All that runs now without a turn that waits for it. When the last one ends
   * outside a turn, often a turn of its own follows.
   */
  | { type: 'background'; tasks: BackgroundTask[] }
  /** How one of them ended. Comes before the list without it. */
  | { type: 'task_ended'; id: string; outcome: Outcome }
  /** The agent's process is gone. The next message opens a new session. */
  | { type: 'closed'; error?: string };

/** The parts that are new. */
export type SessionChange = Partial<
  Pick<SessionConfig, 'model' | 'effort' | 'fast' | 'permission'>
>;

/** The service knows when it began. */
export type BackgroundTask = Omit<Task, 'startedAt'>;

export interface AgentSession {
  send(input: UserInput, how: 'turn' | 'steer'): Promise<void>;
  interrupt(): Promise<void>;
  answer(requestId: string, answer: RequestAnswer): Promise<void>;
  /**
   * Changes the open session. False when the agent cannot do it there: then
   * nothing was changed, and it counts from the next session.
   */
  update(change: SessionChange): Promise<boolean>;
  /** Ends one thing that runs in the background. */
  endTask?(id: string): Promise<void>;
  /** What the context is made of now. Only an agent that says it. */
  context?(): Promise<ContextDetail>;
  /** Reads a `ui://` MCP App resource from a connected server in this live session. */
  mcpAppReadResource?(server: string, uri: string): Promise<McpAppResource>;
  /** Looks up metadata (readOnly, callable) for one tool on a connected MCP server. */
  mcpAppGetToolInfo?(
    server: string,
    tool: string
  ): Promise<McpAppToolInfo | null>;
  /** Calls a read-only, app-callable tool on a connected MCP server without a model turn. */
  mcpAppCallTool?(
    server: string,
    tool: string,
    args: Record<string, unknown>
  ): Promise<McpAppToolResult>;
  /** The number of its process, if the agent says it. */
  pid?(): number | undefined;
  close(): Promise<void>;
  /**
   * Closes it, and ends the agent's program also where it serves other
   * threads, if it does not answer. Without it: `close`.
   */
  restart?(): Promise<void>;
}

export interface AgentAdapter {
  kind: AgentKind;
  probe(setup: Setup): Promise<AgentInfo>;
  open(
    config: SessionConfig,
    setup: Setup,
    emit: (event: AgentEvent) => void
  ): Promise<AgentSession>;
  /** One short answer without tools, for the title of a thread. */
  write?(
    prompt: { system: string; text: string },
    model: string | null,
    setup: Setup
  ): Promise<string>;
  /** Both through the agent's own program, which keeps the account itself. */
  signIn?(setup: Setup, on: SignInEvents): SignInRun;
  signOut?(setup: Setup): Promise<boolean>;
}
