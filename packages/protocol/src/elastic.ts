// Backend-agnostic types for Elastic (Scalable) and Managed Machines.

import type {
  AgentInfo,
  AgentKind,
  Command,
  ContextUse,
  Limit,
  McpApp,
  McpAppResource,
  McpAppToolInfo,
  McpAppToolResult,
  Outcome,
  PermissionLevel,
  Question,
  RequestAnswer,
  SessionSetup,
  Task,
} from './index.ts';

/** Dedicated worker auth header so K8s Pod Proxy / CF Workers never strip it. */
export const WORKER_TOKEN_HEADER = 'x-agent-kit-worker-token';

/** Dedicated egress-proxy admin/audit header (safe behind K8s Pod Proxy). */
export const PROXY_ADMIN_TOKEN_HEADER = 'x-agent-kit-proxy-admin-token';

export const DEFAULT_WORKER_PORT = 4780;
export const DEFAULT_PROXY_PORT = 3128;
export const DEFAULT_PROXY_ADMIN_PORT = 4781;

export type ElasticKind = 'scalable' | 'managed';

export type EnvironmentKind = 'dockerfile' | 'image' | 'vm' | 'existing';

export type WakePhase =
  | 'queued'
  | 'creating'
  | 'waking'
  | 'restoring'
  | 'booting'
  | 'connecting'
  | 'running';

export type ElasticInstanceState =
  | WakePhase
  | 'sleeping'
  | 'destroying'
  | 'destroyed'
  | 'failed';

export type WorkspaceSource =
  | { kind: 'blank' }
  | { kind: 'git'; repo: string; ref?: string }
  | { kind: 'folder'; path: string };

export interface TierInfo {
  id: string;
  label: string;
  cpu?: number;
  memoryMb?: number;
  diskGb?: number;
  gpu?: string;
}

export interface DriverCapabilities {
  kinds: ElasticKind[];
  environmentKind: EnvironmentKind;
  buildLocalImage: boolean;
  sleep: boolean;
  hibernate: boolean;
  persistentDisk: boolean;
  browseFolders: boolean;
  adoptExisting: boolean;
  networkPolicy: boolean;
  proxyInjection: boolean;
  gpu: boolean;
  websocket: boolean;
  wakeTimeoutSec: number;
}

export interface ElasticDriverInfo {
  id: string;
  name: string;
  ok: boolean;
  error?: string;
  capabilities: DriverCapabilities;
  tiers?: TierInfo[];
}

export type EgressInjectionTarget =
  | 'header'
  | 'bearer'
  | 'basic'
  | 'replace-in-header';

export interface EgressInjection {
  /** Env var exposed inside the container holding only the dummy placeholder. */
  envVar: string;
  /** Realistic dummy placeholder value visible inside the container. */
  placeholder: string;
  /** Reference key inside `~/.agent-kit/elastic-secrets.json` (never sent to guest). */
  secretKey: string;
  target: EgressInjectionTarget;
  /** Header to inspect/set (defaults to `Authorization`). */
  headerName?: string;
}

export interface EgressRule {
  id: string;
  name: string;
  hosts: string[];
  methods?: string[];
  pathPrefixes?: string[];
  inject?: EgressInjection;
}

export interface NetworkConfig {
  ingressMode: 'none' | 'port-forward';
  egressMode: 'open' | 'allowlist';
  egressRules: EgressRule[];
}

export interface EgressAuditEntry {
  id: string;
  at: number;
  machineId: string;
  instanceId?: string;
  host: string;
  method: string;
  path: string;
  ruleId?: string;
  ruleName?: string;
  action: 'allowed' | 'injected' | 'blocked';
  status?: number;
  reason?: string;
}

export interface ElasticLimits {
  maxInstances: number;
  /** 1 = isolated per thread, 0 = unlimited threads per instance (Managed). */
  maxThreadsPerInstance: number;
  whenFull: 'reject' | 'queue';
  tier?: string;
  cpu?: number;
  memoryMb?: number;
  diskGb?: number;
  gpu?: string;
  /** Seconds idle before sleeping/snapshotting (0 disables auto-sleep). */
  idleSleepSec: number;
  /** Seconds idle before destroying (0 keeps persistent/managed instances). */
  idleDestroySec: number;
  destroyOnSettle: boolean;
  /** Hard safety lifetime ceiling in seconds (0 disables). */
  maxLifetimeSec: number;
  keepAwake?: boolean;
  maxPermission: PermissionLevel;
  allowedAgents?: AgentKind[];
}

export interface ElasticProviderConfig {
  kind: AgentKind;
  mode: 'setup-token' | 'api-key' | 'persistent';
  /** Secret key in `elastic-secrets.json` (omitted when persistent login on disk). */
  secretKey?: string;
  /** Whether the secret currently has a value stored on the host. */
  hasSecret?: boolean;
}

/** Compact summary advertised on `Machine` so peers and Desktop know elastic targets. */
export interface ElasticMachineSummary {
  id: string;
  name: string;
  kind: ElasticKind;
  driver: string;
  agents: AgentKind[];
  browseFolders: boolean;
  defaultCwd: string;
  activeInstances: number;
  sleepingInstances: number;
  maxInstances: number;
  ready: boolean;
  error?: string;
}

export interface ElasticMachine {
  id: string;
  name: string;
  kind: ElasticKind;
  driver: string;
  driverConfig: Record<string, unknown>;
  /** Editable Dockerfile (when driver supports local builds) or base image name. */
  dockerfile?: string;
  image?: string;
  setupScript?: string;
  defaultCwd: string;
  /** Plain env vars visible inside the container. */
  env: Record<string, string>;
  network: NetworkConfig;
  limits: ElasticLimits;
  providers: ElasticProviderConfig[];
  createdAt: number;
  updatedAt: number;
  /** Live status computed by the controller. */
  ready?: boolean;
  error?: string;
  activeInstances?: number;
  sleepingInstances?: number;
  todayCostUsd?: number;
}

export type CreateElasticMachine = Omit<
  ElasticMachine,
  | 'id'
  | 'createdAt'
  | 'updatedAt'
  | 'ready'
  | 'error'
  | 'activeInstances'
  | 'sleepingInstances'
  | 'todayCostUsd'
>;

export type UpdateElasticMachine = Partial<CreateElasticMachine>;

export interface ElasticInstance {
  id: string;
  machineId: string;
  providerId: string;
  state: ElasticInstanceState;
  phase?: WakePhase;
  threadIds: string[];
  createdAt: number;
  startedAt?: number;
  lastActiveAt: number;
  endedAt?: number;
  exitReason?: string;
  exitCode?: number | null;
  oomKilled?: boolean;
  error?: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  cpuPercent?: number;
  memoryMb?: number;
}

/** Elastic execution metadata carried on `Thread.elastic`. */
export interface ThreadElastic {
  machineId: string;
  machineName: string;
  kind: ElasticKind;
  instanceId?: string;
  state: ElasticInstanceState;
  cwd: string;
  workspace?: WorkspaceSource;
}

export interface WorkerHealth {
  ok: boolean;
  version: string;
  agents: AgentInfo[];
  uptimeMs: number;
  workspaceReady: boolean;
  setupError?: string;
}

export type WorkerBackgroundTask = Omit<Task, 'startedAt'>;

/** Every `AgentEvent` variant plus worker-specific relays. */
export type WorkerEvent =
  | { type: 'session'; sessionId: string | null }
  | { type: 'turn_started' }
  | { type: 'turn_ended'; outcome: Outcome; error?: string }
  | { type: 'text_delta'; id: string; text: string; parentCall?: string }
  | { type: 'reasoning_delta'; id: string; text: string; parentCall?: string }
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
      viewedImage?: boolean;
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
      viewedImage?: boolean;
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
  | { type: 'request_resolved'; requestId: string }
  | { type: 'usage'; usage: ContextUse }
  | { type: 'limit'; limit: Limit | null }
  | { type: 'commands'; commands: Command[] }
  | { type: 'setup'; setup: SessionSetup }
  | { type: 'notice'; text: string }
  | { type: 'background'; tasks: WorkerBackgroundTask[] }
  | { type: 'task_ended'; id: string; outcome: Outcome }
  | { type: 'closed'; error?: string }
  /** Verbatim JSON-RPC 2.0 MCP call from an agent inside the container. */
  | { type: 'mcp_request'; callId: string; body: unknown }
  /** Unprivileged `POST /api/v1/outside` CLI call from inside the container. */
  | { type: 'outside_request'; callId: string; body: unknown }
  /** Native session restore failed or was missing; controller should trigger `handover()`. */
  | { type: 'resume_missed'; sessionId: string; reason?: string };

export interface WorkerEventEnvelope {
  seq: number;
  threadId: string;
  event: WorkerEvent;
}

export interface WorkerPollResponse {
  seq: number;
  events: WorkerEventEnvelope[];
}

export interface WorkerUserInput {
  text: string;
  images: { path: string; mimeType: string }[];
  compactFirst?: boolean;
}

export type WorkerCommand = {
  idempotencyKey: string;
  threadId: string;
} & (
  | {
      type: 'turn_start';
      agent: AgentKind;
      folder: string;
      model: string | null;
      effort: string | null;
      fast: boolean;
      compactAt?: number | null;
      permission: PermissionLevel;
      instructions: string | null;
      sessionId: string | null;
      input: WorkerUserInput;
      env?: Record<string, string>;
      apiKey?: string | null;
      signIn?: 'google' | 'key' | 'platform';
    }
  | { type: 'steer'; input: WorkerUserInput }
  | { type: 'stop' }
  | { type: 'end_task'; taskId: string }
  | { type: 'answer_request'; requestId: string; answer: RequestAnswer }
  | {
      type: 'session_update';
      change: {
        model?: string | null;
        effort?: string | null;
        fast?: boolean;
        permission?: PermissionLevel;
      };
    }
  | { type: 'session_close' }
  | { type: 'session_restart' }
  | {
      type: 'mcp_response';
      callId: string;
      status: number;
      body: unknown;
    }
  | {
      type: 'outside_response';
      callId: string;
      status: number;
      body: unknown;
    }
  | { type: 'mcp_app_read_resource'; server: string; uri: string }
  | { type: 'mcp_app_get_tool_info'; server: string; tool: string }
  | {
      type: 'mcp_app_call_tool';
      server: string;
      tool: string;
      arguments: Record<string, unknown>;
    }
  | {
      type: 'workspace_prepare';
      cwd: string;
      workspace?: WorkspaceSource;
      setupScript?: string;
    }
  | {
      type: 'provider_update';
      env?: Record<string, string>;
      apiKey?: string | null;
    }
);

export interface WorkerCommandResponse {
  ok: boolean;
  taken?: boolean;
  resource?: McpAppResource;
  toolInfo?: McpAppToolInfo | null;
  toolResult?: McpAppToolResult;
  workspace?: { cwd: string; sha?: string };
  error?: string;
}

/** In-memory pool config pushed over `PUT /admin/config` to `agent-kit egress-proxy`. */
export interface ProxyPoolConfig {
  poolId: string;
  proxyUser: string;
  proxyPassword: string;
  egressMode: 'open' | 'allowlist';
  rules: EgressRule[];
  /** Resolved secret values for this pool ONLY (never global `elastic-secrets.json`). */
  secrets: Record<string, string>;
  /** PEM-encoded CA cert & key for TLS MITM on matching hosts. */
  caCertPem: string;
  caKeyPem: string;
}
