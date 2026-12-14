import { useEffect, useState, type ReactNode } from 'react';
import type { Machine, PairingCode } from '@agent-kit/protocol';
import type { Client } from './client.ts';
import { Button, Dialog, Field, Input, Option, Spin } from './ui.tsx';
import { foundAgents } from './words.ts';

// Letting this app into other machines, and other machines into each other.

/** Lets the threads of two machines start and message each other. */
const connect = async (client: Client, other: Client) => {
  const { code } = await other.call<PairingCode>('POST', 'pairing');
  const { address } = other.machine!;
  await client.call('POST', 'peers', { address, code });
};

/** Why two machines cannot be connected now. Null when they can. */
const obstacle = (other: Client, later: string) => {
  if (other.state === 'mismatch')
    return other.older === 'app'
      ? 'This app is too old for it.'
      : 'Update its service first.';
  if (other.state !== 'online') return `Offline. ${later}`;
  if (!other.machine?.address)
    return 'Not reachable from others. `agent-kit status` there says why.';
  return null;
};

function Choices({
  others,
  chosen,
  later,
  busy,
  onChange,
}: {
  others: { name: string; client?: Client }[];
  chosen: Set<string>;
  later: string;
  busy: boolean;
  onChange: (chosen: Set<string>) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      {others.map(({ name, client }) => {
        const on = chosen.has(name);
        // A connection can be ended while the other side is away.
        const problem = client && !on ? obstacle(client, later) : null;
        return (
          <Option
            key={name}
            role="checkbox"
            on={on}
            disabled={busy || Boolean(problem)}
            about={
              problem ??
              (client?.local
                ? 'This Mac'
                : client
                  ? undefined
                  : 'Not in this app')
            }
            onClick={() => {
              const next = new Set(chosen);
              if (!next.delete(name)) next.add(name);
              onChange(next);
            }}
          >
            {name}
          </Option>
        );
      })}
    </div>
  );
}

const Problem = ({ children }: { children: ReactNode }) =>
  children ? (
    <p role="alert" className="text-xs text-destructive-text">
      {children}
    </p>
  ) : null;

/** The machines `client` works with, and those it could work with. */
const othersOf = (client: Client, clients: Client[]) => {
  const known = clients
    .filter((c) => c !== client)
    .map((c) => ({ name: c.name, client: c }));
  const unknown = (client.machine?.peers ?? [])
    .filter((name) => !known.some((k) => k.name === name))
    .map((name) => ({ name, client: undefined }));
  return [...known, ...unknown];
};
const peersOf = (machine: Machine | null) => machine?.peers ?? [];

/** Makes the connections of `client` the chosen ones. Says what did not work. */
function useConnections(client: Client | undefined, clients: Client[]) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async (chosen: Set<string>) => {
    setBusy(true);
    setProblem(null);
    const before = new Set(peersOf(client!.machine));
    try {
      for (const name of before)
        if (!chosen.has(name))
          await client!.call('DELETE', `peers/${encodeURIComponent(name)}`);
      for (const name of chosen)
        if (!before.has(name))
          await connect(client!, clients.find((c) => c.name === name)!);
      return true;
    } catch (error) {
      setProblem((error as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, problem, save };
}

export function WorksWith({
  client,
  clients,
  onClose,
}: {
  client: Client;
  clients: Client[];
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState(new Set(peersOf(client.machine)));
  const { busy, problem, save } = useConnections(client, clients);
  return (
    <Dialog
      title={`${client.name} works with`}
      about="Threads on connected machines can start and message each other."
      onClose={onClose}
      onSubmit={() => void save(chosen).then((ok) => ok && onClose())}
      buttons={
        <>
          <Button kind="second" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy && <Spin />}
            Save
          </Button>
        </>
      }
    >
      <Choices
        others={othersOf(client, clients)}
        chosen={chosen}
        later="It can be connected when it is back."
        busy={busy}
        onChange={setChosen}
      />
      <Problem>{problem}</Problem>
    </Dialog>
  );
}

/** Asks for the address and a code, and then offers to connect the machine. */
export function AddMachine({
  clients,
  onAdded,
  onClose,
}: {
  clients: Client[];
  onAdded: () => Promise<void>;
  onClose: () => void;
}) {
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Record<string, string>>({});
  const [added, setAdded] = useState<string | null>(null);
  if (added) return <Added id={added} clients={clients} onClose={onClose} />;

  const add = async () => {
    setBusy(true);
    setProblem({});
    const local = clients.find((c) => c.local)?.machine;
    const result = await window.desktop.addMachine({
      address,
      code,
      own: local?.address ?? null,
      localName: local?.name ?? null,
    });
    setBusy(false);
    if ('problem' in result)
      return setProblem({ [result.field]: result.problem });
    await onAdded();
    setAdded(result.id);
  };
  return (
    <Dialog
      title="Add a machine"
      about={
        <>
          On the other machine, run <code>agent-kit pair</code>. It prints a
          code that works once, for ten minutes.
        </>
      }
      onClose={onClose}
      onSubmit={() => void add()}
      buttons={
        <>
          <Button kind="second" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={busy || !address.trim() || !code.trim()}
          >
            {busy && <Spin />}
            Add
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        <Field
          label="Address"
          help="Its name in Tailscale"
          problem={problem.address}
        >
          <Input
            autoFocus
            value={address}
            placeholder="linux-box"
            autoCapitalize="off"
            spellCheck={false}
            aria-invalid={Boolean(problem.address)}
            onChange={(e) => setAddress(e.target.value)}
          />
        </Field>
        <Field label="One-time code" problem={problem.code}>
          <Input
            value={code}
            placeholder="XXXX-XXXX"
            className="font-mono"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={Boolean(problem.code)}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
          />
        </Field>
      </div>
    </Dialog>
  );
}

function Added({
  id,
  clients,
  onClose,
}: {
  id: string;
  clients: Client[];
  onClose: () => void;
}) {
  const client = clients.find((c) => c.connection.id === id);
  const others = client ? othersOf(client, clients) : [];
  const { busy, problem, save } = useConnections(client, clients);
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const online = client?.state === 'online' && client.machine !== null;
  // What can be connected is chosen, once it is known.
  useEffect(() => {
    if (!online) return;
    setChosen(
      (before) =>
        before ??
        new Set([
          ...peersOf(client.machine),
          ...others.flatMap((o) =>
            o.client && !obstacle(o.client, '') ? o.name : []
          ),
        ])
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it answers
  }, [online]);

  const blocked = online && !client.machine!.address;
  const offer = online && !blocked && others.length > 0;
  return (
    <Dialog
      title={`${id} is added`}
      onClose={onClose}
      onSubmit={() => {
        if (!offer || !chosen) return onClose();
        void save(chosen).then((ok) => ok && onClose());
      }}
      buttons={
        offer ? (
          <>
            <Button kind="second" disabled={busy} onClick={onClose}>
              Not now
            </Button>
            <Button type="submit" disabled={busy || !chosen?.size}>
              {busy && <Spin />}
              Connect
            </Button>
          </>
        ) : (
          <Button type="submit">Done</Button>
        )
      }
    >
      <p role="status">
        {online ? (
          foundAgents(client.machine!.agents)
        ) : client?.state === 'mismatch' ? (
          client.older === 'app' ? (
            'This app is older than its service. Install the new version of the app to use it.'
          ) : (
            <>
              Its service is older than this app. Run{' '}
              <code>agent-kit update --all</code> on this Mac.
            </>
          )
        ) : (
          <span className="flex items-center gap-2 text-muted-foreground">
            <Spin /> Looking for its agents…
          </span>
        )}
      </p>
      {offer && (
        <div className="flex flex-col gap-2" role="group" aria-label="Connect">
          <p className="font-medium">Let its threads work with</p>
          <Choices
            others={others}
            chosen={chosen ?? new Set()}
            later="Connect it later from its menu."
            busy={busy}
            onChange={setChosen}
          />
        </div>
      )}
      <Problem>{problem}</Problem>
    </Dialog>
  );
}

export function RemoveMachine({
  client,
  onRemoved,
  onClose,
}: {
  client: Client;
  onRemoved: () => Promise<void>;
  onClose: () => void;
}) {
  const { name, connection } = client;
  return (
    <Dialog
      title={`Remove ${name}?`}
      onClose={onClose}
      buttons={
        <>
          <Button kind="second" autoFocus onClick={onClose}>
            Cancel
          </Button>
          <Button
            kind="danger"
            onClick={() => {
              onClose();
              void window.desktop.removeMachine(connection.id).then(onRemoved);
            }}
          >
            Remove
          </Button>
        </>
      }
    >
      <p>
        Its threads disappear from this app. They stay on {name} and keep
        working. To add it again you need a new code.
      </p>
    </Dialog>
  );
}
