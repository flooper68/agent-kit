import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { AgentKind } from '@agent-kit/protocol';
import { Dialog, DropdownMenu } from '@agent-kit/ui';
import {
  Blocks,
  Ellipsis,
  Gauge,
  Link2,
  Monitor,
  Moon,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { Client } from './client.ts';
import { useAttempt, useNarrow, useStored } from './hooks.ts';
import { otherOf, type Link } from './links.ts';
import { MachineMap } from './MachineMap.tsx';
import {
  AddMachine,
  RemoveMachine,
  StateWord,
  useLinks,
  workingOn,
  WorksWith,
} from './Machines.tsx';
import { MachineIcon } from './places.tsx';
import { ProviderRows } from './ProviderMark.tsx';
import { clientOf, Providers, type Place } from './Providers.tsx';
import { ConnectionBanner } from './Service.tsx';
import {
  Button,
  IconButton,
  MenuItem,
  Segments,
  Toggle,
  WithCode,
} from './ui.tsx';
import { useSync } from './Sync.tsx';
import {
  agentName,
  capital,
  count,
  dayAndTime,
  listOf,
  soon,
} from './words.ts';

/** A machine in the list: the same as on the map, in words. */
function MachineRow({
  client,
  clients,
  links,
  onConnect,
  onProvider,
  onChanged,
}: {
  client: Client;
  clients: Client[];
  links: Link[];
  onConnect: () => void;
  onProvider: (kind: AgentKind) => void;
  onChanged: () => Promise<void>;
}) {
  const [removing, setRemoving] = useState(false);
  const { state, machine, name, local, lastSeen, older } = client;
  const mine = links.filter((l) => l.a === client || l.b === client);
  const others = clients.length > 1 || Boolean(machine?.peers.length);
  const peers = [
    ...mine
      .filter((l) => l.state !== 'half')
      .map((l) => otherOf(l, client).name),
    ...(state === 'online' ? machine!.peers : []).filter(
      (peer) => !clients.some((c) => c.name === peer)
    ),
  ];
  const broken = mine
    .filter((l) => l.state === 'half')
    .map((l) => otherOf(l, client).name);
  const working = workingOn(client).length;
  const outdated = state === 'mismatch' && older !== 'app' && !local;
  const about = outdated
    ? 'Run `agent-kit update --all` on this Mac'
    : capital(
        [
          local && 'This Mac',
          state === 'offline' &&
            lastSeen &&
            `last seen ${dayAndTime(lastSeen)}`,
          state === 'offline' && 'trying again by itself',
          peers.length
            ? `works with ${listOf(peers)}`
            : state === 'online' && others && 'works with no other machine',
          state === 'online' &&
            working > 0 &&
            `${count(working, 'thread')} ${working > 1 ? 'work' : 'works'}`,
        ]
          .filter(Boolean)
          .join(' · ')
      );
  return (
    <li className="border-t px-3.5 py-3 first:border-t-0">
      <div className="flex items-center gap-2.5">
        <MachineIcon client={client} size={16} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium">{name}</span>
          {about && (
            <span className="text-xs text-muted-foreground">
              <WithCode text={about} />
            </span>
          )}
          {broken.length > 0 && (
            <span className="text-xs text-warning-text">
              The link with {listOf(broken)} is there on one side only. Choose
              Works with… to repair it.
            </span>
          )}
        </div>
        <StateWord client={client} />
        {(others || !local) && (
          <DropdownMenu>
            <DropdownMenu.Trigger asChild>
              <IconButton icon={Ellipsis} label={`Actions for ${name}`} />
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end" className="min-w-[180px]">
              <MenuItem
                icon={Link2}
                disabled={state !== 'online'}
                onSelect={onConnect}
              >
                Works with…
              </MenuItem>
              {!local && (
                <>
                  <DropdownMenu.Separator />
                  <MenuItem
                    icon={Trash2}
                    danger
                    onSelect={() => setRemoving(true)}
                  >
                    Remove…
                  </MenuItem>
                </>
              )}
            </DropdownMenu.Content>
          </DropdownMenu>
        )}
      </div>
      {removing && (
        <RemoveMachine
          client={client}
          onRemoved={onChanged}
          onClose={() => setRemoving(false)}
        />
      )}
      <div className="pl-[26px] pt-1.5">
        <ProviderRows client={client} onOpen={onProvider} />
      </div>
      {state !== 'online' && (local || state !== 'offline') && !outdated && (
        <div className="pt-2.5">
          <ConnectionBanner client={client} />
        </div>
      )}
    </li>
  );
}

/** How much of each subscription is used, as its agent says it. */
function Limits({ clients }: { clients: Client[] }) {
  const online = clients.filter((c) => c.state === 'online');
  const away = clients.filter((c) => c.state !== 'online').map((c) => c.name);
  return (
    <div className="flex flex-col gap-4">
      {online.map((client) => {
        const agents = client.machine?.agents.filter((a) => !a.problem) ?? [];
        return (
          <section key={client.connection.id} aria-label={client.name}>
            <h3 className="mb-2 flex items-center gap-2 font-medium">
              <MachineIcon client={client} />
              {client.name}
            </h3>
            <ul className="card">
              {!agents.length && (
                <li className="px-3.5 py-3 text-muted-foreground">
                  No agent is ready here.
                </li>
              )}
              {agents.map(({ kind, plan, windows }) => (
                <li
                  key={kind}
                  className="flex gap-3 border-t px-3.5 py-2.5 first:border-t-0"
                >
                  <div className="flex w-[92px] shrink-0 flex-col">
                    <span className="font-medium">{agentName(kind)}</span>
                    {plan && (
                      <span className="text-xs text-muted-foreground">
                        {capital(plan)} plan
                      </span>
                    )}
                  </div>
                  <div className="usage">
                    {!windows.length && (
                      <span className="col-span-4 text-muted-foreground">
                        {client.machine?.providers?.[kind]?.usage === false
                          ? 'Turned off in Providers.'
                          : 'It does not say how much is used.'}
                      </span>
                    )}
                    {windows.map(({ name, percent, resetsAt }) => (
                      <Fragment key={name}>
                        <span className="truncate" title={name}>
                          {name}
                        </span>
                        <span
                          className="meter"
                          data-high={percent >= 80 || undefined}
                        >
                          <i style={{ width: `${Math.min(100, percent)}%` }} />
                        </span>
                        <span
                          className={`text-right text-xs tabular-nums ${percent >= 80 ? 'text-warning-text' : ''}`}
                        >
                          {Math.round(percent)}% used
                        </span>
                        <span
                          className="truncate text-right text-xs tabular-nums text-muted-foreground"
                          title={
                            resetsAt ? capital(dayAndTime(resetsAt)) : undefined
                          }
                        >
                          {resetsAt && `Resets ${soon(resetsAt)}`}
                        </span>
                      </Fragment>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <Note>
        {online.length > 1 &&
          'Limits belong to the subscription, so two machines with the same sign-in show the same numbers.'}
        {away.length > 0 && ` ${notConnected(away)}.`}
      </Note>
    </div>
  );
}

const notConnected = (names: string[]) =>
  `${listOf(names)} ${names.length > 1 ? 'are' : 'is'} not connected`;
const Note = ({ children }: { children: ReactNode }) => (
  <p className="text-xs text-muted-foreground empty:hidden">{children}</p>
);

/** How many turns threads may start among themselves before they pause. */
function Turns({
  clients,
  onTyped,
}: {
  clients: Client[];
  onTyped: (typed: boolean) => void;
}) {
  const attempt = useAttempt();
  const online = clients.filter((c) => c.state === 'online');
  const saved = online[0]?.machine?.settings.maxTurnsAlone;
  const [typed, setTyped] = useState<string | null>(null);
  const save = async () => {
    if (typed === null) return;
    const maxTurnsAlone = Number(typed);
    if (typed.trim() && maxTurnsAlone !== saved)
      for (const client of online)
        await attempt(client.call('PATCH', 'machine', { maxTurnsAlone }));
    setTyped(null);
  };
  useEffect(() => {
    onTyped(typed !== null);
    return () => onTyped(false);
  }, [onTyped, typed]);
  return (
    <form
      className="flex items-center gap-4 px-3.5 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="font-medium">
          Pause after this many turns without you
        </span>
        <span className="text-xs text-muted-foreground">
          For threads that start and wake each other. 0 means no end.
        </span>
      </div>
      <input
        type="number"
        min={0}
        step={1}
        aria-label="Turns"
        disabled={saved === undefined}
        value={typed ?? saved ?? ''}
        className="field w-[72px] text-right [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
        onChange={(e) => setTyped(e.target.value)}
        onBlur={() => void save()}
      />
    </form>
  );
}

/** Off at first: it spends the subscription with nobody there. */
function AfterLimit({ clients }: { clients: Client[] }) {
  const attempt = useAttempt();
  const online = clients.filter((c) => c.state === 'online');
  const on = online[0]?.machine?.settings.continueAfterLimit ?? false;
  const busy = useRef(false);
  const change = async () => {
    if (busy.current) return;
    busy.current = true;
    for (const client of online)
      await attempt(
        client.call('PATCH', 'machine', { continueAfterLimit: !on })
      );
    busy.current = false;
  };
  return (
    <div className="flex items-center gap-4 border-t px-3.5 py-3">
      <div className="flex min-w-0 flex-1 flex-col">
        <span id="after-limit" className="font-medium">
          Continue by itself after a limit
        </span>
        <span className="text-xs text-muted-foreground">
          A thread that stopped at a limit goes on when it resets. This spends
          your subscription while nobody is there.
        </span>
      </div>
      <Toggle
        on={on}
        aria-labelledby="after-limit"
        disabled={!online.length}
        onClick={() => void change()}
      />
    </div>
  );
}

const SECTIONS = {
  machines: { title: 'Machines', icon: Monitor },
  providers: { title: 'Providers', icon: Blocks },
  limits: { title: 'Limits', icon: Gauge },
  alone: { title: 'Working alone', icon: Moon },
};
type Section = keyof typeof SECTIONS;

const VIEWS = [
  { key: 'map', text: 'Map' },
  { key: 'list', text: 'List' },
];

/** A panel over the window. What is behind it goes on. */
export function Settings({
  clients,
  adding = false,
  onChanged,
  onClose,
}: {
  clients: Client[];
  /** Begins with the page that adds a machine. */
  adding?: boolean;
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const [section, setSection] = useState<Section>('machines');
  /** A page inside Machines: adding one, or what this one works with. */
  const [page, setPage] = useState<'add' | Client | null>(
    adding ? 'add' : null
  );
  const typed = useRef(false);
  const onTyped = useCallback((is: boolean) => void (typed.current = is), []);
  const back = () => setPage(null);
  const [place, setPlace] = useState<Place>({ machine: null, kind: null });
  const shown = clientOf(clients, place);
  const sync = useSync(clients, shown, place.kind);
  const openProvider = (client: Client, kind: AgentKind) => {
    setPage(null);
    setPlace({ machine: client.connection.id, kind });
    setSection('providers');
  };
  const links = useLinks(clients);
  const narrow = useNarrow();
  const [stored, setView] = useStored<string | null>('machines-view', null);
  const view = VIEWS.some((v) => v.key === stored)
    ? stored!
    : clients.length > 1
      ? 'map'
      : 'list';
  const map = section === 'machines' && !page && view === 'map' && !narrow;
  const escape = useRef<(() => boolean) | null>(null);

  // What is used changes all the time, and the service looks only now and then.
  const online = clients.filter((c) => c.state === 'online');
  useEffect(
    () => {
      for (const client of online)
        client.call('GET', 'machine?refresh').catch(() => {});
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each that answers
    [online.map((c) => c.connection.id).join()]
  );

  const away = clients.filter((c) => c.state !== 'online').map((c) => c.name);
  const { title } = SECTIONS[section];
  /** The pages this one is inside of, and the way back to each. */
  const parents: [title: string, open: () => void][] = [];
  let pageTitle: string | null = null;
  if (section === 'machines' && page) {
    parents.push([title, back]);
    pageTitle = page === 'add' ? 'Add a machine' : `${page.name} works with`;
  }
  if (section === 'providers' && place.kind) {
    parents.push([title, () => setPlace({ ...place, kind: null })]);
    pageTitle = agentName(place.kind);
    // Models are there only while the machine answers.
    if (place.models && shown?.state === 'online') {
      parents.push([pageTitle, () => setPlace({ ...place, models: false })]);
      pageTitle = 'Models';
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content
        className="panel h-[min(640px,100vh-96px)] w-[min(880px,100vw-64px)] max-w-none bg-background p-0 max-[759px]:h-[min(640px,100vh-64px)] max-[759px]:w-[calc(100vw-32px)]"
        // What was typed is not lost by a click beside the panel.
        onPointerDownOutside={(e) => {
          if (typed.current || document.querySelector('[data-typed]'))
            e.preventDefault();
        }}
        // Escape first takes back what is typed, and closes what is open inside.
        onEscapeKeyDown={(e) => {
          if (
            document.activeElement?.hasAttribute('data-typed') ||
            escape.current?.()
          )
            e.preventDefault();
        }}
      >
        <Dialog.Title className="panel-title">Settings</Dialog.Title>
        <nav className="panel-nav" aria-label="Settings">
          {(Object.keys(SECTIONS) as Section[]).map((key) => {
            const { title, icon: Icon } = SECTIONS[key];
            return (
              <button
                key={key}
                type="button"
                aria-current={key === section ? 'page' : undefined}
                className="nav"
                onClick={() => {
                  setSection(key);
                  back();
                  setPlace({ ...place, kind: null });
                }}
              >
                <Icon
                  size={16}
                  strokeWidth={1.75}
                  className={key === section ? '' : 'text-muted-foreground'}
                />
                {title}
              </button>
            );
          })}
        </nav>
        <div className="panel-head">
          {pageTitle ? (
            <h2 className="flex min-w-0 flex-1 items-center gap-1.5">
              {parents.map(([title, open]) => (
                <Fragment key={title}>
                  <button
                    type="button"
                    className="shrink-0 text-muted-foreground hover:text-foreground"
                    onClick={open}
                  >
                    {title}
                  </button>
                  <span className="text-muted-foreground">/</span>
                </Fragment>
              ))}
              <span className="truncate font-medium">{pageTitle}</span>
            </h2>
          ) : (
            <h2 className="min-w-0 flex-1 truncate font-medium">
              {/* The row of sections says it in a small window. */}
              <span className="max-[759px]:sr-only">{title}</span>
            </h2>
          )}
          {section === 'machines' && !page && !narrow && (
            <Segments
              label="View"
              options={VIEWS}
              value={view}
              onChange={setView}
            />
          )}
          {section === 'machines' && !page && (
            <Button small kind="second" onClick={() => setPage('add')}>
              <Plus size={14} strokeWidth={1.75} />
              Add a machine
            </Button>
          )}
          {section === 'providers' && !place.models && sync.button}
          <IconButton icon={X} label="Close" onClick={onClose} />
        </div>
        <div className="panel-body" data-map={map || undefined}>
          {page === 'add' ? (
            <AddMachine
              clients={clients}
              onAdded={onChanged}
              onTyped={onTyped}
              onClose={back}
            />
          ) : page ? (
            <WorksWith client={page} clients={clients} onClose={back} />
          ) : map ? (
            <MachineMap
              clients={clients}
              links={links}
              escape={escape}
              onAdd={() => setPage('add')}
              onChanged={onChanged}
              onProvider={openProvider}
              onLeave={onClose}
            />
          ) : section === 'machines' ? (
            <ul className="card">
              {clients.map((client) => (
                <MachineRow
                  key={client.connection.id}
                  client={client}
                  clients={clients}
                  links={links.links}
                  onConnect={() => setPage(client)}
                  onProvider={(kind) => openProvider(client, kind)}
                  onChanged={onChanged}
                />
              ))}
            </ul>
          ) : section === 'providers' ? (
            <Providers
              clients={clients}
              place={place}
              note={sync.result}
              onPlace={setPlace}
              onLeave={onClose}
            />
          ) : section === 'limits' ? (
            <Limits clients={clients} />
          ) : (
            <div className="flex flex-col gap-2.5">
              <div className="card">
                <Turns clients={clients} onTyped={onTyped} />
                <AfterLimit clients={clients} />
              </div>
              <Note>
                Saved at once
                {clients.length > 1 && ', on every connected machine'}.
                {away.length > 0 &&
                  ` ${notConnected(away)} and ${away.length > 1 ? 'keep' : 'keeps'} the old values.`}
              </Note>
            </div>
          )}
        </div>
      </Dialog.Content>
    </Dialog>
  );
}
