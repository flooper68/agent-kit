import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Machine, PairingCode } from '@agent-kit/protocol';
import type { Client } from './client.ts';
import { Check } from 'lucide-react';
import { useAttempt } from './hooks.ts';
import { linksOf, type Link } from './links.ts';
import { Button, Dialog, Field, Input, Option, Spin } from './ui.tsx';
import { foundAgents, listOf } from './words.ts';
import { computer } from './computer.ts';

// Letting this app into other machines, and other machines into each other.

/** Lets the threads of two machines start and message each other. */
const connect = async (client: Client, other: Client) => {
  const { code } = await other.call<PairingCode>('POST', 'pairing');
  const { address } = other.machine!;
  await client.call('POST', 'peers', { address, code });
};

/** Why two machines cannot be connected now. Null when they can. */
export const obstacle = (other: Client, later: string) => {
  if (other.state === 'mismatch')
    return other.older === 'app'
      ? 'This app is too old for it.'
      : 'Update its service first.';
  if (other.state !== 'online') return `Offline. ${later}`;
  if (!other.machine?.address)
    return 'Not reachable from others. `agent-kit status` there says why.';
  return null;
};

const STATES = {
  online: ['bg-success', 'Online'],
  connecting: ['', 'Connecting'],
  offline: ['border-[1.5px] border-muted-foreground', 'Offline'],
  refused: ['bg-warning', 'Not accepted'],
  mismatch: ['bg-warning', 'Update needed'],
} as const;

export function StateWord({ client: { state } }: { client: Client }) {
  const [dot, word] = STATES[state];
  return (
    <span
      className={`flex shrink-0 items-center gap-1.5 text-xs ${dot === 'bg-warning' ? 'text-warning-text' : 'text-muted-foreground'}`}
    >
      {dot ? (
        <i className={`h-2 w-2 rounded-full ${dot}`} />
      ) : (
        <Spin size={12} />
      )}
      {word}
    </span>
  );
}

export const workingOn = (client: Client) =>
  [...client.threads.values()].filter(
    (t) => t.status === 'working' && !t.archived
  );

const UNDO_MS = 10_000;

export type Links = ReturnType<typeof useLinks>;

/** The links between the machines of this app, and how to change them. */
export function useLinks(clients: Client[]) {
  const attempt = useAttempt();
  const found = linksOf(clients);
  const [joining, setJoining] = useState<[Client, Client] | null>(null);
  const [note, setNote] = useState<ReactNode>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  // The two sides do not say it at the same moment. Only what stays is broken.
  const broken = found.flatMap((l) => (l.state === 'half' ? l.key : [])).join();
  const [lasting, setLasting] = useState(broken);
  useEffect(() => {
    const wait = setTimeout(() => setLasting(broken), 800);
    return () => clearTimeout(wait);
  }, [broken]);
  const links = found.map(
    (link): Link =>
      link.state === 'half' && !lasting.split(',').includes(link.key)
        ? { ...link, state: 'whole', missing: undefined }
        : link
  );

  const say = (text: ReactNode) => {
    clearTimeout(timer.current);
    setNote(text);
    timer.current = setTimeout(() => setNote(null), UNDO_MS);
  };
  const join = async (one: Client, other: Client) => {
    const pair = [one, other].sort(
      (a, b) => clients.indexOf(a) - clients.indexOf(b)
    ) as [Client, Client];
    setJoining(pair);
    setNote(null);
    if (await attempt(connect(...pair)))
      say(`${pair[0].name} works with ${pair[1].name}`);
    setJoining(null);
  };
  const part = async ({ a, b, missing }: Link) => {
    const [by, other] = missing === a || a.state !== 'online' ? [b, a] : [a, b];
    if (
      !(await attempt(
        by.call('DELETE', `peers/${encodeURIComponent(other.name)}`)
      ))
    )
      return;
    if (missing) return say('The link is removed');
    if (other.state !== 'online')
      return say(
        `Removed on ${by.name}. ${other.name} is away and keeps its side.`
      );
    say(
      <>
        {a.name} and {b.name} no longer work with each other.{' '}
        <button
          type="button"
          className="text-info-text hover:underline"
          onClick={() => void join(a, b)}
        >
          Undo
        </button>
      </>
    );
  };
  return { links, joining, note, join, part };
}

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
                ? `This ${computer()}`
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

/** A page of the settings: what it is about, its fields and its buttons. */
const Page = ({
  about,
  dialog,
  onSubmit,
  children,
  buttons,
}: {
  about?: ReactNode;
  /** In a dialog of its own, where the buttons stand at the right. */
  dialog?: boolean;
  onSubmit: () => void;
  children: ReactNode;
  buttons: ReactNode;
}) => (
  <form
    className="flex max-w-[440px] flex-col gap-4"
    onSubmit={(e) => {
      e.preventDefault();
      onSubmit();
    }}
  >
    {about && <p>{about}</p>}
    {children}
    <div className={`flex gap-2 ${dialog ? 'justify-end' : ''}`}>{buttons}</div>
  </form>
);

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
    <Page
      about="Threads on connected machines can start and message each other."
      onSubmit={() => void save(chosen).then((ok) => ok && onClose())}
      buttons={
        <>
          <Button type="submit" disabled={busy}>
            {busy && <Spin />}
            Save
          </Button>
          <Button kind="second" onClick={onClose}>
            Cancel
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
    </Page>
  );
}

/** Asks for the address and a code, and then offers to connect the machine. */
export function AddMachine({
  clients,
  dialog,
  onAdded,
  onTyped,
  onClose,
}: {
  clients: Client[];
  /** In a dialog of its own, for a person who may not have Agent Kit here. */
  dialog?: boolean;
  onAdded: () => Promise<void>;
  /** Whether the fields hold something that would be lost. */
  onTyped: (typed: boolean) => void;
  onClose: () => void;
}) {
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Record<string, string>>({});
  const [added, setAdded] = useState<string | null>(null);
  const typed = !added && Boolean(address || code);
  useEffect(() => {
    onTyped(typed);
    return () => onTyped(false);
  }, [onTyped, typed]);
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
      renamed: clients
        .filter((c) => !c.local && c.name !== c.connection.id)
        .map((c) => c.connection.id),
    });
    setBusy(false);
    if ('problem' in result)
      return setProblem({ [result.field]: result.problem });
    await onAdded();
    setAdded(result.id);
  };
  const cancel = (
    <Button kind="second" onClick={onClose}>
      Cancel
    </Button>
  );
  return (
    <Page
      about={
        <>
          On the other machine, {dialog && 'where Agent Kit is installed, '}run{' '}
          <code>agent-kit pair</code>. It prints a code that works once, for ten
          minutes.
        </>
      }
      dialog={dialog}
      onSubmit={() => void add()}
      buttons={
        <>
          {dialog && cancel}
          <Button
            type="submit"
            disabled={busy || !address.trim() || !code.trim()}
          >
            {busy && <Spin />}
            {dialog ? 'Connect' : 'Add'}
          </Button>
          {!dialog && cancel}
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
    </Page>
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
    <Page
      onSubmit={() => {
        if (!offer || !chosen) return onClose();
        void save(chosen).then((ok) => ok && onClose());
      }}
      buttons={
        offer ? (
          <>
            <Button type="submit" disabled={busy || !chosen?.size}>
              {busy && <Spin />}
              Connect
            </Button>
            <Button kind="second" disabled={busy} onClick={onClose}>
              Not now
            </Button>
          </>
        ) : (
          <Button type="submit">Done</Button>
        )
      }
    >
      <div role="status" className="flex gap-2">
        <Check size={16} strokeWidth={1.75} className="mt-px shrink-0" />
        <div className="flex flex-col">
          <span className="font-medium">{id} is added</span>
          <span className="text-muted-foreground">
            {online ? (
              foundAgents(client.machine!.agents)
            ) : client?.state === 'mismatch' ? (
              client.older === 'app' ? (
                'This app is older than its service. Install the new version of the app to use it.'
              ) : (
                <>
                  Its service is older than this app. Run{' '}
                  <code>agent-kit update --all</code> on this {computer()}.
                </>
              )
            ) : (
              <span className="flex items-center gap-2 text-muted-foreground">
                <Spin /> Looking for its agents…
              </span>
            )}
          </span>
        </div>
      </div>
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
    </Page>
  );
}

/** What a name may hold: what `agent-kit service install` allows. */
export const toMachineName = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 40);

export function RenameMachine({
  client,
  clients,
  onClose,
}: {
  client: Client;
  clients: Client[];
  onClose: () => void;
}) {
  const { name, machine } = client;
  const blocked = machine?.renameBlockedBy ?? [];
  const older = Boolean(machine) && machine!.formerNames === undefined;
  // An earlier name is still allowed: it is the way back.
  const earlier = blocked.length ? (machine?.formerNames ?? []) : [];
  const [value, setValue] = useState(earlier.at(-1) ?? name);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const why = `Update Agent Kit on ${listOf(blocked)} first. Otherwise ${blocked.length > 1 ? 'their' : 'its'} threads lose the contact with this machine.`;
  if (older || (blocked.length && !earlier.length))
    return (
      <Dialog
        title={`Rename ${name}`}
        onClose={onClose}
        buttons={
          <Button kind="second" autoFocus onClick={onClose}>
            Close
          </Button>
        }
      >
        <p>{older ? `Update Agent Kit on ${name} to rename it.` : why}</p>
      </Dialog>
    );
  /** Every name the others have or had: old addresses still lead there. */
  const taken = clients
    .filter((c) => c !== client)
    .flatMap((c) => [c.name, ...(c.machine?.formerNames ?? [])])
    .concat(machine?.peers ?? []);
  const name2 = value.replace(/-+$/, '');
  const shown =
    problem ??
    (taken.includes(name2)
      ? `${name2} is already the name of another machine.`
      : earlier.length && name2 !== name && !earlier.includes(name2)
        ? why
        : null);
  const submit = async () => {
    if (!name2 || shown || busy) return;
    if (name2 === name) return onClose();
    setBusy(true);
    try {
      await client.call('PATCH', 'machine', { name: name2 });
      onClose();
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={`Rename ${name}`}
      onClose={onClose}
      onSubmit={() => void submit()}
      buttons={
        <>
          <Button kind="second" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!name2 || Boolean(shown) || busy}>
            {busy && <Spin />}
            Rename
          </Button>
        </>
      }
    >
      {earlier.length > 0 && (
        <p>
          {`Until ${listOf(blocked)} ${blocked.length > 1 ? 'have' : 'has'} the update, this machine can only take back an earlier name: ${earlier.join(' or ')}.`}
        </p>
      )}
      <Field
        label="Name"
        help="Small letters, digits and dashes"
        problem={shown}
      >
        <Input
          autoFocus
          value={value}
          aria-invalid={Boolean(shown)}
          onChange={(e) => {
            setProblem(null);
            setValue(toMachineName(e.target.value));
          }}
        />
      </Field>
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
