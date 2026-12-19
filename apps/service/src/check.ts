import type {
  AgentInfo,
  RequestAnswer,
  SendMessage,
  StartThread,
  StopThread,
  ThreadChange,
  WorkspaceSource,
} from '@agent-kit/protocol';
import { LEVELS, UserError } from './common.ts';

// What an app may send about threads. Anything else is refused with a reason.

type Check = [what: string, is: (value: unknown) => boolean];
const isText = (value: unknown) => typeof value === 'string';
const isObject = (value: unknown) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const TEXT: Check = ['a text', isText];
const TEXT_OR_NULL: Check = ['a text or null', (v) => v === null || isText(v)];
const YES_OR_NO: Check = ['true or false', (v) => typeof v === 'boolean'];
const TEXTS: Check = [
  'a list of texts',
  (v) => Array.isArray(v) && v.every(isText),
];
const OBJECT: Check = ['an object', isObject];
const oneOf = (...values: string[]): Check => [
  `one of: ${values.join(', ')}`,
  (v) => values.includes(v as string),
];

type Fields<T> = { [K in keyof Required<T>]: Check };

/** Only these fields, each of its type. One that is missing is fine. */
const only = <T extends object>(input: T, fields: Fields<T>): T => {
  const out: Partial<T> = {};
  for (const [key, [what, is]] of Object.entries(fields) as [
    keyof T & string,
    Check,
  ][]) {
    const value = input[key];
    if (value === undefined) continue;
    if (!is(value)) throw new UserError(`"${key}" must be ${what}.`);
    out[key] = value;
  }
  return out as T;
};

const MESSAGE: Fields<SendMessage> = {
  id: TEXT,
  text: TEXT,
  attachments: TEXTS,
  how: oneOf('queue', 'steer'),
};
export const readMessage = (input: SendMessage): SendMessage =>
  only({ ...input, text: input.text ?? '' }, MESSAGE);

const CHOICES = {
  model: TEXT_OR_NULL,
  effort: TEXT_OR_NULL,
  fast: YES_OR_NO,
  permission: oneOf(...LEVELS),
  instructions: TEXT_OR_NULL,
  title: TEXT,
};

const SAFE_GIT_SLUG = /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/;
const SAFE_GIT_REF = /^[a-zA-Z0-9._/@][a-zA-Z0-9._/@+-]{0,255}$/;

export const readWorkspace = (input: WorkspaceSource): WorkspaceSource => {
  if (!isObject(input) || !isText((input as { kind?: unknown }).kind))
    throw new UserError('"workspace" must name a kind.');
  if (input.kind === 'blank') return { kind: 'blank' };
  if (input.kind === 'git') {
    const out = only(input, { kind: TEXT, repo: TEXT, ref: TEXT });
    const repo = out.repo?.trim() ?? '';
    if (!repo || /[\s\0]/.test(repo))
      throw new UserError('"workspace.repo" must be a valid git repository.');
    if (repo.startsWith('https://')) {
      let parsed: URL;
      try {
        parsed = new URL(repo);
      } catch {
        throw new UserError('"workspace.repo" must be a valid https URL.');
      }
      if (parsed.protocol !== 'https:' || !parsed.hostname)
        throw new UserError('"workspace.repo" must be a valid https URL.');
    } else if (
      !SAFE_GIT_SLUG.test(repo) ||
      repo.includes('..') ||
      repo.startsWith('-')
    ) {
      throw new UserError(
        '"workspace.repo" must be "owner/repo" or an https:// URL.'
      );
    }
    if (out.ref !== undefined) {
      const ref = out.ref.trim();
      if (
        !ref ||
        ref.startsWith('-') ||
        ref.includes('..') ||
        !SAFE_GIT_REF.test(ref)
      )
        throw new UserError('"workspace.ref" is not a valid git ref.');
      out.ref = ref;
    }
    out.repo = repo;
    return out;
  }
  if (input.kind === 'folder') {
    const out = only(input, { kind: TEXT, path: TEXT });
    if (!out.path?.trim() || out.path.includes('\0'))
      throw new UserError('"workspace.path" must be a non-empty text.');
    return out;
  }
  throw new UserError('"workspace.kind" must be one of: blank, git, folder.');
};

export const readStart = (input: StartThread): StartThread => {
  const start = only(input, {
    ...CHOICES,
    id: TEXT,
    agent: TEXT,
    folder: TEXT_OR_NULL,
    message: OBJECT,
    member: TEXT,
    channel: TEXT,
    channelReplyTo: TEXT,
    elasticMachine: TEXT,
    workspace: OBJECT,
  });
  // An agent of a project brings its own program.
  if (!start.agent && start.member === undefined)
    throw new UserError('Choose an agent.');
  if (start.channel !== undefined && start.member === undefined)
    throw new UserError('Choose an agent for the channel.');
  if (start.message) start.message = readMessage(start.message);
  if (start.workspace) start.workspace = readWorkspace(start.workspace);
  return start;
};

/** Claude takes no window under this. */
export const LEAST_COMPACT = 100_000;
const WINDOW: Check = [
  `null, or a whole number of tokens from ${LEAST_COMPACT}`,
  (v) => v === null || (Number.isInteger(v) && (v as number) >= LEAST_COMPACT),
];

export const readChange = (input: ThreadChange): ThreadChange =>
  only(input, {
    ...CHOICES,
    compactAt: WINDOW,
    agent: TEXT,
    pinned: YES_OR_NO,
    archived: YES_OR_NO,
    unread: YES_OR_NO,
    withParent: YES_OR_NO,
  });

export const readStop = (input: StopThread): StopThread =>
  only(input, {
    children: YES_OR_NO,
    withParent: YES_OR_NO,
    background: YES_OR_NO,
  });

export const readAnswer = (input: RequestAnswer): RequestAnswer => {
  if (input.kind === 'approval' && typeof input.approved === 'boolean')
    return only(input, {
      kind: TEXT,
      approved: YES_OR_NO,
      message: TEXT,
    });
  if (
    input.kind === 'question' &&
    isObject(input.answers) &&
    Object.values(input.answers).every(isText)
  )
    return { kind: 'question', answers: input.answers };
  throw new UserError('This is no answer to a request.');
};

/**
 * Whether the agent has what was chosen for it. `now` is what the thread has:
 * it may keep a model that is gone. Nothing is known of an agent that is not
 * ready.
 */
export const checkChoices = (
  agent: AgentInfo | undefined,
  chosen: Pick<ThreadChange, 'model' | 'effort' | 'permission'>,
  now: Pick<ThreadChange, 'model'> = {}
) => {
  if (!agent) return;
  const { name, models, permissions } = agent;
  const { permission, effort } = chosen;
  if (permission && permissions.length && !permissions.includes(permission))
    throw new UserError(
      `${name} has no permission "${permission}". It has: ${permissions.join(', ')}.`
    );
  if (!models.length) return;
  const model = chosen.model === undefined ? now.model : chosen.model;
  const known = models.find((m) => m.id === (model ?? 'default'));
  if (chosen.model && chosen.model !== 'default' && !known)
    throw new UserError(
      `${name} has no model "${chosen.model}". It has: ${models.map((m) => m.id).join(', ')}.`
    );
  if (!effort) return;
  // The model that "default" stands for may not be named.
  const efforts = new Set((known ? [known] : models).flatMap((m) => m.efforts));
  if (!efforts.has(effort))
    throw new UserError(
      efforts.size
        ? `${known?.name ?? name} has no effort "${effort}". It has: ${[...efforts].join(', ')}.`
        : `${known?.name ?? name} has no effort setting.`
    );
};
