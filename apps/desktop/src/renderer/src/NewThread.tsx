import { useState } from 'react';
import { CircleAlert, TriangleAlert } from 'lucide-react';
import { sameModel, type Choices } from './choices.ts';
import type { Client } from './client.ts';
import { Composer } from './Composer.tsx';
import { useAttempt } from './hooks.ts';
import { ModelPicker } from './ModelPicker.tsx';
import { PermissionPicker } from './Pickers.tsx';
import { FolderPicker, MachinePicker, usePlace } from './places.tsx';
import { latestSetups, QuickSetup } from './QuickSetup.tsx';
import { ConnectionBanner } from './Service.tsx';
import { ShortHint, shortOf } from './Short.tsx';
import { canSignIn, setsOf } from './standing.ts';
import { Banner, Button, Spin, WithCode } from './ui.tsx';
import { folderName, listOf } from './words.ts';
import { keyOf, useWorld } from './world.ts';

export function NewThread({
  clients,
  onAddMachine,
}: {
  clients: Client[];
  onAddMachine?: () => void;
}) {
  const { all, open, openOverview, openSignIn } = useWorld();
  const attempt = useAttempt();
  const chosen = usePlace(clients);
  const { client, elastic, agent, agents, place, change, chooseAgent } = chosen;
  const [checking, setChecking] = useState(false);
  const [wantsFast, setFast] = useState(false);
  // Choosing a quick setup puts the cursor back into the message.
  const [focus, setFocus] = useState(0);
  if (!client) return null;

  const { folder } = place;
  const working = (on: Client, path: string | null) =>
    all.filter(
      (e) =>
        e.client === on &&
        !e.thread.elastic &&
        e.thread.folder === path &&
        e.thread.startedAt !== null
    );
  const sharing = elastic ? [] : working(client, folder);
  const online = client.state === 'online';
  const short = shortOf(client);
  const allOff = !elastic && agents.length > 0 && agents.every((a) => a.off);
  const problem = elastic
    ? null
    : allOff
      ? `All providers are off on ${client.name}. Turn one on in Settings, Providers.`
      : agents.every((a) => a.problem)
        ? `No agent is ready on ${client.name}. ${agents[0]?.problem ?? ''}`
        : agent?.problem;
  const set = setsOf(client).find((s) => s.kind === agent?.kind);
  const signIn = set && !set.info?.signedIn && canSignIn(set);
  const off = !online || Boolean(problem);
  // Faster costs more: off for each new thread, and not remembered.
  const fast =
    wantsFast &&
    Boolean(
      (
        agent?.models.find((m) => sameModel(m.id, place.model)) ??
        agent?.models[0]
      )?.fast
    );
  const picker = {
    agent,
    value: { ...place, fast },
    onChange: ({ fast: on, ...rest }: Partial<Choices>) => {
      if (on !== undefined) setFast(on);
      if (Object.keys(rest).length) change(rest);
    },
    side: 'bottom',
    disabled: off,
  } as const;

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 pb-8 pt-[clamp(24px,17.5vh,140px)]">
      <div className="w-full max-w-[640px]">
        <h1 className="mb-6 text-center text-2xl font-medium leading-8 tracking-[-0.015em]">
          {!all.length
            ? 'Start your first thread'
            : elastic
              ? `Start a thread on ${elastic.name}`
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
                !allOff &&
                (signIn ? (
                  <Button
                    small
                    kind="quiet"
                    onClick={() => openSignIn(client, set.kind)}
                  >
                    Sign in
                  </Button>
                ) : (
                  <Button
                    small
                    kind="quiet"
                    disabled={checking}
                    onClick={() => {
                      setChecking(true);
                      void attempt(
                        client.call('GET', 'machine?refresh')
                      ).finally(() => setChecking(false));
                    }}
                  >
                    {checking && <Spin />}
                    Check again
                  </Button>
                ))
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
          focus={focus}
          client={client}
          clients={clients}
          draftKey="new"
          folder={folder ?? client.machine?.folders[0]}
          workspaceFolder={folder}
          side="bottom"
          commands={agent?.commands ?? []}
          placeholder="What should the agent do?"
          rows={2}
          off={off}
          left={<PermissionPicker {...picker} />}
          right={
            <ModelPicker
              {...picker}
              agents={agents}
              onAgent={(kind, model) => {
                setFast(false);
                chooseAgent(kind, model);
              }}
              onOpen={() => client.refresh()}
              // Another agent may be the way out of a problem.
              disabled={!online}
            />
          }
          onSend={async (message) => {
            const { model, effort, permission, elasticMachine, workspace } =
              place;
            const thread = await client.start({
              agent: agent!.kind,
              folder: elasticMachine ? (folder ?? undefined) : folder,
              model,
              effort,
              ...(fast && { fast }),
              permission,
              ...(elasticMachine && { elasticMachine }),
              ...(elasticMachine && workspace && { workspace }),
              message,
            });
            open(keyOf(client, thread));
          }}
        />
        <div className="tray">
          <MachinePicker
            chosen={chosen}
            clients={clients}
            onAdd={onAddMachine}
          />
          <FolderPicker chosen={chosen} />
          {short && (
            <button
              type="button"
              aria-label={short}
              data-tip={`${short}. Opens Overview`}
              className="ml-auto rounded px-2 hover:underline"
              onClick={openOverview}
            >
              <ShortHint text={short} />
            </button>
          )}
        </div>
        <QuickSetup
          setups={latestSetups(all)}
          chosen={place}
          manyMachines={clients.length > 1}
          working={(setup) => working(setup.client, setup.place.folder).length}
          onChoose={(next) => {
            change({ ...next, elasticMachine: null, workspace: null });
            setFocus((n) => n + 1);
          }}
        />
      </div>
    </div>
  );
}
