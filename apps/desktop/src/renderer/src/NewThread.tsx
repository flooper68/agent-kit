import { useState } from 'react';
import { CircleAlert, Folder, TriangleAlert } from 'lucide-react';
import type { Client } from './client.ts';
import { Composer } from './Composer.tsx';
import { useAttempt } from './hooks.ts';
import { ModelPicker, PermissionPicker } from './Pickers.tsx';
import {
  AgentPicker,
  FolderPicker,
  MachinePicker,
  useFolderDialog,
  usePlace,
} from './places.tsx';
import { ConnectionBanner } from './Service.tsx';
import { Banner, Button, Spin, WithCode } from './ui.tsx';
import { count, folderName, listOf, shortPath } from './words.ts';
import { keyOf, useWorld } from './world.ts';

export function NewThread({
  clients,
  onAddMachine,
}: {
  clients: Client[];
  onAddMachine?: () => void;
}) {
  const { all, open } = useWorld();
  const attempt = useAttempt();
  const chosen = usePlace(clients);
  const { client, agent, agents, place, change } = chosen;
  const { pick, dialog } = useFolderDialog(client);
  const [checking, setChecking] = useState(false);
  // Choosing a folder puts the cursor back into the message.
  const [focus, setFocus] = useState(0);
  if (!client) return null;

  const { folder } = place;
  const here = all.filter((e) => e.client === client);
  const working = (path: string) =>
    here.filter(
      ({ thread }) => thread.folder === path && thread.startedAt !== null
    );
  const sharing = folder ? working(folder) : [];
  const online = client.state === 'online';
  const problem = agents.every((a) => a.problem)
    ? `No agent is ready on ${client.name}. ${agents[0]?.problem ?? ''}`
    : agent?.problem;
  const off = !online || Boolean(problem);
  const picker = {
    agent,
    value: place,
    onChange: change,
    side: 'bottom',
    disabled: off,
  } as const;

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 pb-8 pt-[clamp(24px,17.5vh,140px)]">
      <div className="w-full max-w-[640px]">
        <h1 className="mb-6 text-center text-2xl font-medium leading-8 tracking-[-0.015em]">
          {!all.length
            ? 'Start your first thread'
            : folder
              ? `Start a thread in ${folderName(folder)}`
              : 'Start a thread'}
        </h1>
        <div className="mb-2 flex flex-col gap-2 empty:hidden">
          <ConnectionBanner client={client} />
          {online && client.machine && problem && (
            <Banner
              icon={CircleAlert}
              tone="problem"
              action={
                <Button
                  small
                  kind="quiet"
                  disabled={checking}
                  onClick={() => {
                    setChecking(true);
                    void attempt(client.call('GET', 'machine?refresh')).finally(
                      () => setChecking(false)
                    );
                  }}
                >
                  {checking && <Spin />}
                  Check again
                </Button>
              }
            >
              <WithCode text={problem} />
            </Banner>
          )}
          {sharing.length > 0 && (
            <Banner
              icon={TriangleAlert}
              tone="warning"
              action={
                <Button
                  small
                  kind="quiet"
                  onClick={() => open(sharing[0]!.key)}
                >
                  Open it
                </Button>
              }
            >
              {listOf(sharing.slice(0, 2).map((e) => `“${e.thread.title}”`))}{' '}
              {sharing.length > 1 ? 'are' : 'is'} working in this folder. Two
              agents can overwrite each other’s changes.
            </Banner>
          )}
        </div>
        <Composer
          key={focus}
          client={client}
          draftKey="new"
          commands={agent?.commands ?? []}
          placeholder="What should the agent do?"
          rows={2}
          off={off}
          left={<PermissionPicker {...picker} />}
          right={<ModelPicker {...picker} />}
          onSend={async (message) => {
            const { model, effort, permission } = place;
            const thread = await client.start({
              agent: agent!.kind,
              folder,
              model,
              effort,
              permission,
              message,
            });
            open(keyOf(client, thread));
          }}
        />
        <div className="tray">
          <FolderPicker chosen={chosen} pick={pick} />
          <MachinePicker
            chosen={chosen}
            clients={clients}
            onAdd={onAddMachine}
          />
          <AgentPicker chosen={chosen} />
        </div>
        {(client.machine?.folders.length ?? 0) > 0 && (
          <div className="mt-8">
            <h2 className="px-2 pb-1 text-xs text-muted-foreground">
              Recent folders
            </h2>
            {client.machine!.folders.slice(0, 5).map((path) => {
              const busy = working(path);
              const threads = here.filter((e) => e.thread.folder === path);
              return (
                <button
                  key={path}
                  type="button"
                  className="nav"
                  onClick={() => {
                    change({ folder: path });
                    setFocus((n) => n + 1);
                  }}
                >
                  <Folder
                    size={15}
                    strokeWidth={1.75}
                    className="text-muted-foreground"
                  />
                  <span className="shrink-0">{folderName(path)}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                    {shortPath(path)}
                  </span>
                  <span className="flex min-w-0 items-center gap-[5px] text-xs text-muted-foreground">
                    {busy.length > 0 && <Spin size={12} />}
                    <span className="truncate">
                      {busy.length === 1
                        ? `${busy[0]!.thread.title} is working`
                        : busy.length
                          ? `${busy.length} threads are working`
                          : count(threads.length, 'thread')}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
      {dialog}
    </div>
  );
}
