import { useState } from 'react';
import { Select } from '@agent-kit/ui';
import type { Thread } from '@agent-kit/protocol';
import type { Client } from './client.ts';
import { Composer } from './Composer.tsx';
import { useStored } from './hooks.ts';
import { Pickers, type Choices } from './Pickers.tsx';

interface Last extends Choices {
  agent: string | null;
  folder: string | null;
}
const FIRST: Last = {
  agent: null,
  folder: null,
  model: null,
  effort: null,
  permission: 'edits',
};
const NONE = 'none';
const OTHER = 'other';

/** The last part of a path. */
export const folderName = (path: string) =>
  path.split('/').filter(Boolean).at(-1) ?? path;

export function NewThread({
  client,
  onStarted,
}: {
  client: Client;
  onStarted: (thread: Thread) => void;
}) {
  // The last choices are the next ones.
  const [last, setLast] = useStored<Last>('last-choices', FIRST);
  const [picked, setPicked] = useState<string[]>([]);
  const agents = client.machine?.agents.filter((a) => a.installed) ?? [];
  const agent = agents.find((a) => a.kind === last.agent) ?? agents[0];
  const recent = client.machine?.folders ?? [];
  const folders = [
    ...new Set([...(last.folder ? [last.folder] : []), ...picked, ...recent]),
  ];

  const chooseFolder = async (value: string) => {
    if (value !== OTHER)
      return setLast({ ...last, folder: value === NONE ? null : value });
    const folder = await window.desktop.pickFolder();
    if (!folder) return;
    setPicked([folder, ...picked]);
    setLast({ ...last, folder });
  };

  return (
    <div className="m-auto flex w-full max-w-2xl flex-col gap-3 p-6">
      <h1 className="text-lg font-semibold">New thread</h1>
      <Select
        ariaLabel="Folder"
        value={last.folder ?? NONE}
        options={[
          { value: NONE, label: 'No folder' },
          ...folders.map((path) => ({
            value: path,
            label: `${folderName(path)} — ${path}`,
          })),
          { value: OTHER, label: 'Choose another folder…' },
        ]}
        onValueChange={(value) => void chooseFolder(value)}
      />
      {agent?.problem && (
        <p role="alert" className="text-sm text-destructive">
          {agent.name}: {agent.problem}
        </p>
      )}
      <Composer
        client={client}
        draftKey="new"
        commands={agent?.commands ?? []}
        working={false}
        placeholder="What should the agent do?"
        onStop={() => {}}
        onSend={async (message) => {
          if (!agent) throw new Error('No agent is installed on this machine.');
          const { folder, model, effort, permission } = last;
          onStarted(
            await client.start({
              agent: agent.kind,
              folder,
              model,
              effort,
              permission,
              message,
            })
          );
        }}
      >
        <Pickers
          agent={agent}
          value={last}
          onChange={(change) => setLast({ ...last, ...change })}
        />
      </Composer>
    </div>
  );
}
