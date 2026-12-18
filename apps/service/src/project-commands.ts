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
  tool('project_create', { name, description: o.description });

export const projectUpdate = ([project]: string[], o: ProjectOptions) =>
  tool('project_update', {
    project,
    name: o.name,
    description: o.description,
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
