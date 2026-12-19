import { threadCommand } from './outside.ts';

// `agent-kit project`, `agent-kit agent` and `agent-kit summary`: what the app
// does with projects, for a person in a terminal. They are the agents' tools,
// asked as a program outside Agent Kit. Inside a thread the thread asks, with
// what it may do. The app brings a change to the other machines.

export interface ProjectOptions {
  name?: string;
  description?: string;
  role?: string;
  folder?: string;
  agent?: string;
  model?: string;
  effort?: string;
  permission?: string;
  head?: boolean;
  channel?: string;
  project?: string;
  kind?: string;
  limit?: string;
  before?: string;
  'reply-to'?: string;
  file?: string[];
  members?: string;
  archive?: boolean;
  restore?: boolean;
  off?: boolean;
  'notes-budget'?: string;
  color?: string;
  icon?: string;
}

const tool = (name: string, input: object) =>
  threadCommand(
    name,
    Object.fromEntries(
      Object.entries(input).filter(([, value]) => value !== undefined)
    ),
    {}
  );

export const projectList = () => tool('project_list', {});

export const projectCreate = ([name]: string[], o: ProjectOptions) =>
  tool('project_create', {
    name,
    description: o.description,
    color: o.color,
    icon: o.icon,
  });

const intOpt = (raw: string | undefined, flag: string) => {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed))
    throw new Error(`Write --${flag} as a whole number.`);
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n))
    throw new Error(`Write --${flag} as a valid integer.`);
  return n;
};

export const projectUpdate = ([project]: string[], o: ProjectOptions) =>
  tool('project_update', {
    project,
    name: o.name,
    description: o.description,
    notes_budget: intOpt(o['notes-budget'], 'notes-budget'),
    color: o.color,
    icon: o.icon,
  });

export const projectPause =
  (paused: boolean) =>
  ([project]: string[]) =>
    tool('project_update', { project, paused });

export const projectArchive =
  (archived: boolean) =>
  ([project]: string[]) =>
    tool('project_update', { project, archived });

export const agentPause =
  (paused: boolean) =>
  ([agent]: string[]) =>
    tool('agent_update', { agent, paused });

export const projectRemove = ([project]: string[]) =>
  tool('project_remove', { project });

export const agentAdd = ([project, name]: string[], o: ProjectOptions) =>
  tool('agent_add', {
    project,
    name,
    role: o.role ?? '',
    folder: o.folder,
    agent: o.agent,
    model: o.model,
    effort: o.effort,
    permission: o.permission,
    head: o.head || undefined,
    color: o.color,
    icon: o.icon,
  });

export const agentUpdate = ([agent]: string[], o: ProjectOptions) =>
  tool('agent_update', {
    agent,
    name: o.name,
    role: o.role,
    folder: o.folder,
    program: o.agent,
    model: o.model,
    effort: o.effort,
    permission: o.permission,
    head: o.head || undefined,
    color: o.color,
    icon:
      o.icon === undefined
        ? undefined
        : o.icon === '' || o.icon === 'none'
          ? null
          : o.icon,
  });

export const agentRemove = ([agent]: string[]) =>
  tool('agent_remove', { agent });

export const projectLately = ([project]: string[]) =>
  tool('project_lately', { project });

export const projectHistory = ([project]: string[]) =>
  tool('project_history', { project });

export const agentFeed = ([agent]: string[]) => tool('agent_feed', { agent });

export const agentSend = ([agent, message]: string[]) =>
  tool('agent_send', { agent, message });

export const agentSearch = ([agent, query]: string[]) =>
  tool('history_search', { agent, query });

export const summaryRead = ([agent]: string[]) =>
  tool('summary_read', { agent });

export const noteList = ([project]: string[]) => tool('note_list', { project });

export const noteAdd = ([project, text]: string[]) =>
  tool('note_add', { project, text });

export const noteRemove = ([project, note]: string[]) =>
  tool('note_remove', { project, note });

export const projectSearch = ([project, query]: string[], o: ProjectOptions) =>
  tool('search', {
    project,
    query,
    channel: o.channel,
    limit: intOpt(o.limit, 'limit'),
  });

export const topicRead = ([topicId]: string[], o: ProjectOptions) =>
  tool('topic_read', {
    topic_id: topicId,
    project: o.project,
    channel: o.channel,
    limit: intOpt(o.limit, 'limit'),
  });

export const topicList = ([project]: string[], o: ProjectOptions) =>
  tool('topic_list', {
    project,
    channel: o.channel,
    limit: intOpt(o.limit, 'limit'),
  });

export const channelHistory = (
  [project, channel]: string[],
  o: ProjectOptions
) =>
  tool('channel_history', {
    project,
    channel,
    before: intOpt(o.before, 'before'),
    limit: intOpt(o.limit, 'limit'),
  });

export const channelCreate = ([project, name]: string[], o: ProjectOptions) =>
  tool('channel_create', {
    project,
    name,
    description: o.description,
    members:
      o.members !== undefined
        ? o.members
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined,
  });

export const channelUpdate = (
  [project, channel]: string[],
  o: ProjectOptions
) =>
  tool('channel_update', {
    project,
    channel,
    name: o.name,
    description: o.description,
    members:
      o.members === ''
        ? null
        : o.members !== undefined
          ? o.members
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined,
    archived: o.archive ? true : o.restore ? false : undefined,
  });

export const channelRemove = ([project, channel]: string[]) =>
  tool('channel_remove', { project, channel });

export const messagePost = (
  [project, channel, message]: string[],
  o: ProjectOptions
) =>
  tool('message_post', {
    project,
    channel,
    message,
    reply_to: o['reply-to'],
    files: o.file?.length ? o.file : undefined,
  });

export const messageReact = ([messageId, emoji]: string[], o: ProjectOptions) =>
  tool('message_react', {
    message_id: messageId,
    emoji,
    on: o.off ? false : true,
  });

export const activityList = ([project]: string[], o: ProjectOptions) =>
  tool('activity_list', {
    project,
    kind: o.kind,
    before: intOpt(o.before, 'before'),
    limit: intOpt(o.limit, 'limit'),
  });

export const instructionsRead = ([project]: string[]) =>
  tool('instructions_read', { project });

export const instructionsWrite = ([project, text]: string[]) =>
  tool('instructions_write', { project, text });
