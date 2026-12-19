import { useState } from 'react';
import { Folder, FolderX } from 'lucide-react';
import { AgentIcon } from './AgentIcon.tsx';
import { fitting } from './choices.ts';
import type { Client } from './client.ts';
import { MachineIcon, type Place } from './places.tsx';
import { Button, Spin } from './ui.tsx';
import {
  effortName,
  folderName,
  modelName,
  modelsOf,
  PERMISSIONS,
  shortPath,
} from './words.ts';
import type { Entry } from './world.ts';

export interface Setup {
  key: string;
  client: Client;
  place: Place;
}

/** How many recent setups show at first, and how many each "Load more" adds. */
export const INITIAL_SETUPS = 10;
export const MORE_SETUPS_STEP = 10;

/**
 * The latest places where a person started a thread, each with the model, the
 * effort and the permission it had last, if they are still there. Only those
 * that work now.
 */
export function latestSetups(all: Entry[], most?: number): Setup[] {
  if (most !== undefined && most <= 0) return [];
  const setups = new Map<string, Setup>();
  const own = all
    .filter(
      ({ client, thread }) =>
        client.state === 'online' && !thread.parent && !thread.elastic
    )
    .sort((a, b) => b.thread.createdAt - a.thread.createdAt);
  for (const { client, thread } of own) {
    const folder = thread.ownFolder ? null : thread.folder;
    const machine = client.connection.id;
    const key = JSON.stringify([machine, folder, thread.agent]);
    const agent = client.machine?.agents.find((a) => a.kind === thread.agent);
    if (setups.has(key) || !agent || agent.problem) continue;
    setups.set(key, {
      key,
      client,
      place: {
        machine,
        folder,
        agent: agent.kind,
        ...fitting(agent, thread),
      },
    });
    if (most !== undefined && setups.size >= most) break;
  }
  return [...setups.values()];
}

/** One click chooses the machine, the folder and how the agent works there. */
export function QuickSetup({
  setups,
  chosen,
  manyMachines,
  working,
  onChoose,
}: {
  setups: Setup[];
  chosen: Place;
  manyMachines: boolean;
  working: (setup: Setup) => number;
  onChoose: (place: Place) => void;
}) {
  const [limit, setLimit] = useState(INITIAL_SETUPS);
  if (!setups.length) return null;
  const visible = setups.slice(0, limit);
  const remaining = setups.length - visible.length;
  return (
    <section className="mt-8" aria-labelledby="quick-setup">
      <h2 id="quick-setup" className="px-1 pb-2 text-xs text-muted-foreground">
        Quick setup
      </h2>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-2">
        {visible.map((setup) => {
          const { key, client, place } = setup;
          const { folder, agent, model, effort, permission } = place;
          const Icon = folder ? Folder : FolderX;
          const busy = working(setup);
          const on = (Object.keys(place) as (keyof Place)[]).every(
            (part) => place[part] === chosen[part]
          );
          return (
            <button
              key={key}
              type="button"
              className="setup"
              aria-pressed={on}
              data-tip={folder ? shortPath(folder) : undefined}
              onClick={() => onChoose(place)}
            >
              <span className="flex w-full items-center gap-2">
                <Icon
                  size={15}
                  strokeWidth={1.75}
                  className="text-muted-foreground"
                />
                <span className="min-w-0 flex-1 truncate font-medium">
                  {folder ? folderName(folder) : 'No folder'}
                </span>
                {busy > 0 && (
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    <Spin size={12} />
                    {busy} working
                  </span>
                )}
              </span>
              {manyMachines && (
                <span className="setup-line">
                  <MachineIcon client={client} size={13} />
                  <span className="truncate">{client.name}</span>
                </span>
              )}
              <span className="setup-line">
                <AgentIcon kind={agent!} size={13} />
                <span className="truncate">
                  {[
                    modelName(modelsOf(client.machine, agent!), model),
                    effort && effortName(effort),
                    PERMISSIONS[permission].label,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      {remaining > 0 && (
        <div className="mt-2.5 flex justify-center">
          <Button
            small
            kind="quiet"
            onClick={() => setLimit((n) => n + MORE_SETUPS_STEP)}
          >
            Load more ({remaining})
          </Button>
        </div>
      )}
    </section>
  );
}
