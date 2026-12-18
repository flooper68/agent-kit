import { useEffect, useState } from 'react';
import type { Lately, LatelyEntry, Project } from '@agent-kit/protocol';
import { Hash, MessageSquare, Pencil } from 'lucide-react';
import type { Client } from './client.ts';
import { channelById, clientOf, threadsOf, useProjects } from './projects.ts';
import { ago } from './words.ts';
import { keyOf, useWorld } from './world.ts';

// What happened in a project lately (0.3 step 4): who wrote to whom, and what
// its agents changed. Each machine with an agent of the project tells its part.

export interface Row {
  client: Client;
  entry: LatelyEntry;
}

/** The rows of all machines, the newest first; a change two machines know, once. */
export function merge(parts: { client: Client; lately: Lately }[]): Row[] {
  const seen = new Set<string>();
  const rows: Row[] = [];
  for (const { client, lately } of parts)
    for (const entry of lately.entries) {
      const key =
        entry.kind === 'change'
          ? `change/${entry.by}/${entry.what}/${entry.member ?? ''}/${entry.at}`
          : `${client.connection.id}/${entry.thread}/${entry.at}/${entry.from}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ client, entry });
    }
  return rows.sort((a, b) => b.entry.at - a.entry.at);
}

export const ROWS = 30;

const nameOf = (name: string | null) => name ?? 'You';

/** "Lead to Builder", or "Lead changed the role of Builder". */
export const headOf = (entry: LatelyEntry) =>
  entry.kind === 'message'
    ? `${nameOf(entry.from)} to ${nameOf(entry.to)}`
    : `${entry.by} changed ${entry.what === 'role' ? `the role of ${entry.member}` : 'the description'}`;

export function LatelyPart({
  project,
  now,
}: {
  project: Project;
  now: number;
}) {
  const { all, open } = useWorld();
  const { clients } = useProjects();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const hosts = [
    ...new Set(
      project.members
        .map((m) => clientOf(clients, m))
        .filter((c): c is Client => c?.state === 'online')
    ),
  ];
  // Loaded again when a topic of the project changes, or the project does.
  const changes = project.members
    .flatMap((m) =>
      threadsOf(all, m).map(
        (e) => `${e.thread.id}:${e.thread.status}:${e.thread.queued}`
      )
    )
    .join();
  const ids = hosts.map((c) => c.connection.id).join();
  useEffect(() => {
    if (!hosts.length) return;
    let gone = false;
    const failed: string[] = [];
    void Promise.all(
      hosts.map(async (client) => ({
        client,
        lately: await client
          .call<Lately>('GET', `projects/${project.id}/lately`)
          .catch((e: Error & { status?: number }) => {
            // An older service has no such route: it tells nothing.
            if (e.status !== 404)
              failed.push(client.machine?.name ?? client.connection.id);
            return { entries: [], more: false };
          }),
      }))
    ).then((parts) => {
      if (gone) return;
      setRows(merge(parts));
      setProblem(
        failed.length
          ? `${failed.join(' and ')} did not tell what happened there.`
          : null
      );
    });
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as it changes
  }, [project.id, project.updated, changes, ids]);
  const shown = hosts.length ? (rows ?? []).slice(0, ROWS) : [];
  return (
    <section aria-label="Lately">
      <div className="page-label">Lately</div>
      {!hosts.length && (
        <p className="text-[13px] text-muted-foreground">
          {project.members.length
            ? 'None of the machines of its agents is online.'
            : 'No agent yet. What its agents write to you and to each other shows here.'}
        </p>
      )}
      {problem && <p className="text-[13px] text-destructive">{problem}</p>}
      {rows && !shown.length && (
        <p className="text-[13px] text-muted-foreground">
          Nothing yet. What you and its agents write to each other shows here.
        </p>
      )}
      {shown.length > 0 && (
        <ul className="lately">
          {shown.map(({ client, entry }) => {
            const Icon = entry.kind === 'change' ? Pencil : MessageSquare;
            const head = headOf(entry);
            const ch =
              entry.kind === 'message'
                ? channelById(project, entry.channel)
                : undefined;
            const line = (
              <>
                <Icon
                  size={13}
                  strokeWidth={1.75}
                  className="mt-0.5 shrink-0 text-muted-foreground"
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <b className="truncate font-medium">{head}</b>
                    {ch && (
                      <span className="inline-flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground">
                        <Hash size={10} strokeWidth={2} />
                        {ch.name}
                      </span>
                    )}
                  </span>
                  {entry.kind === 'message' && (
                    <span className="block truncate text-muted-foreground">
                      {entry.text.split('\n')[0]}
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {ago(entry.at, now)}
                </span>
              </>
            );
            const key = `${client.connection.id}/${entry.kind}/${entry.at}/${head}`;
            return (
              <li key={key}>
                {entry.kind === 'message' ? (
                  <button
                    type="button"
                    className="lately-row"
                    onClick={() => open(keyOf(client, { id: entry.thread }))}
                  >
                    {line}
                  </button>
                ) : (
                  <div className="lately-row">{line}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
