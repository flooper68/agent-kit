import type { Channel, Project } from '@agent-kit/protocol';
import { Hash } from 'lucide-react';
import { channelById, useProjects } from './projects.ts';
import { findEntry, useWorld, type Entry } from './world.ts';
import { When } from './When.tsx';

// Every thread of a project, helpers too (0.3 step 4, board 7.2).

export interface ThreadRow {
  entry: Entry;
  /** The agent whose topic it is, or whose topic it helps. */
  agent: string | null;
  kind: 'Topic' | 'Helper';
  /** The project channel this topic belongs to, if any. */
  channel: Channel | null;
  /** For a helper: the thread that started it. */
  by: string | null;
}

/** The threads of a project on all machines, the latest active first. */
export function threadsOfProject(all: Entry[], project: Project): ThreadRow[] {
  const names = new Map(project.members.map((m) => [m.id, m.name]));
  /** The nearest topic at or above a thread, on any machine. */
  const topicOf = (e: Entry, seen = new Set<Entry>()): Entry | null => {
    if (e.thread.member) return e;
    const parent = e.thread.parent && findEntry(all, e.thread.parent, e.client);
    if (!parent || seen.has(parent)) return null;
    seen.add(parent);
    return topicOf(parent, seen);
  };
  const agentOf = (e: Entry) => {
    const member = topicOf(e)?.thread.member;
    return (member && names.get(member)) ?? null;
  };
  // Helpers on another machine, or from before helpers had a project, are
  // found by the topic above them.
  const mine = (e: Entry) =>
    e.thread.project === project.id || agentOf(e) !== null;
  return all
    .filter(mine)
    .sort((a, b) => b.thread.updatedAt - a.thread.updatedAt)
    .map((entry) => {
      const topic = entry.thread.member !== undefined;
      const parent =
        entry.thread.parent &&
        findEntry(all, entry.thread.parent, entry.client);
      return {
        entry,
        agent: agentOf(entry),
        kind: topic ? 'Topic' : 'Helper',
        channel: channelById(project, entry.thread.channel) ?? null,
        by: !topic && parent ? parent.thread.title : null,
      };
    });
}

export function AllThreads({
  project,
  now,
}: {
  project: Project;
  now: number;
}) {
  const { all, open } = useWorld();
  const { showPage } = useProjects();
  const rows = threadsOfProject(all, project);
  if (!rows.length)
    return (
      <p className="text-[13px] text-muted-foreground">
        No thread yet. What you write to the project starts the first one.
      </p>
    );
  return (
    <table className="all-threads">
      <thead>
        <tr>
          <th>Thread</th>
          <th>Agent</th>
          <th>Kind</th>
          <th>Helps</th>
          <th>Activity</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ entry, agent, kind, channel, by }) => (
          <tr key={entry.key} onClick={() => open(entry.key)}>
            <td>
              <button
                type="button"
                className="truncate text-left font-medium"
                onClick={(e) => {
                  e.stopPropagation();
                  open(entry.key);
                }}
              >
                {entry.thread.title}
              </button>
            </td>
            <td>{agent ?? '—'}</td>
            <td>
              {channel ? (
                <button
                  type="button"
                  className="channel-pill"
                  onClick={(e) => {
                    e.stopPropagation();
                    showPage({
                      kind: 'channel',
                      project: project.id,
                      id: channel.id,
                    });
                  }}
                >
                  <Hash size={11} strokeWidth={2} />
                  <span className="truncate">{channel.name}</span>
                </button>
              ) : (
                kind
              )}
            </td>
            <td className="truncate">{by}</td>
            <td>
              <When thread={entry.thread} now={now} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
