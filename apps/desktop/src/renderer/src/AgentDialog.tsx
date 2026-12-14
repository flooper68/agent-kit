import { useState, type ReactNode } from 'react';
import type { Client } from './client.ts';
import { ModelPicker } from './ModelPicker.tsx';
import { PermissionPicker } from './Pickers.tsx';
import { FolderPicker, MachinePicker, usePlace } from './places.tsx';
import { Button, Dialog, Field, Input, Spin, TextArea } from './ui.tsx';
import { keyOf, useWorld, type Entry } from './world.ts';

/** Name and instructions, with what the service says about them. */
function AgentForm({
  title,
  about,
  first,
  label,
  children,
  onSave,
  onClose,
}: {
  title: string;
  about: string;
  first: { name: string; instructions: string };
  label: string;
  children?: ReactNode;
  onSave: (value: { name: string; instructions: string }) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(first.name);
  const [instructions, setInstructions] = useState(first.instructions);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Dialog
      wide
      title={title}
      about={about}
      onClose={onClose}
      onSubmit={() => {
        setBusy(true);
        onSave({ name: name.trim(), instructions }).then(onClose, (error) => {
          setProblem((error as Error).message);
          setBusy(false);
        });
      }}
      buttons={
        <>
          <Button kind="second" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!name.trim() || busy}>
            {busy && <Spin />}
            {label}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        <Field
          label="Name"
          help="Other threads write to it by this name."
          problem={problem}
        >
          <Input
            autoFocus
            value={name}
            placeholder="Reviewer"
            aria-invalid={Boolean(problem)}
            onChange={(e) => {
              setName(e.target.value);
              setProblem(null);
            }}
          />
        </Field>
        <Field label="Instructions">
          <TextArea
            rows={6}
            value={instructions}
            placeholder="What it is responsible for, and how it should answer"
            onChange={(e) => setInstructions(e.target.value)}
          />
        </Field>
        {children}
      </div>
    </Dialog>
  );
}

const Group = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex flex-col gap-1.5" role="group" aria-label={label}>
    <span className="font-medium">{label}</span>
    <div className="flex items-center gap-0.5 rounded-[10px] border p-[3px]">
      {children}
    </div>
  </div>
);

export function NewAgent({
  clients,
  onClose,
}: {
  clients: Client[];
  onClose: () => void;
}) {
  const { open } = useWorld();
  const chosen = usePlace(clients);
  const { client, agent, agents, place, change, chooseAgent } = chosen;
  const picker = { agent, value: place, onChange: change } as const;
  return (
    <AgentForm
      title="New agent"
      about="A thread with a role that stays open."
      label="Create"
      first={{ name: '', instructions: '' }}
      onClose={onClose}
      onSave={async ({ name, instructions }) => {
        if (!client || !agent) throw new Error('No agent is ready.');
        const { folder, model, effort, permission } = place;
        const thread = await client.start({
          agent: agent.kind,
          folder,
          model,
          effort,
          permission,
          name,
          instructions,
        });
        open(keyOf(client, thread));
      }}
    >
      <Group label="Where it works">
        <MachinePicker chosen={chosen} clients={clients} />
        <FolderPicker chosen={chosen} />
      </Group>
      <Group label="How it works">
        <ModelPicker
          {...picker}
          agents={agents}
          onAgent={chooseAgent}
          onOpen={() => client?.refresh()}
          align="start"
          // Inside the dialog, with the name still in sight.
          className="h-[280px] w-[432px]"
        />
        <PermissionPicker {...picker} side="bottom" />
      </Group>
    </AgentForm>
  );
}

export function EditAgent({
  entry: { client, thread },
  onClose,
}: {
  entry: Entry;
  onClose: () => void;
}) {
  return (
    <AgentForm
      title={`Edit ${thread.name}`}
      about="New instructions count from the next turn."
      label="Save"
      first={{
        name: thread.name ?? '',
        instructions: thread.instructions ?? '',
      }}
      onClose={onClose}
      onSave={({ name, instructions }) =>
        client.call('PATCH', `threads/${thread.id}`, {
          name,
          title: name,
          instructions,
        })
      }
    />
  );
}
