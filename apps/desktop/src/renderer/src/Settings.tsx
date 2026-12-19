import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  AgentKind,
  Model,
  Settings as Values,
  TitleModel,
} from '@agent-kit/protocol';
import { Dialog, DropdownMenu } from '@agent-kit/ui';
import {
  Blocks,
  ChevronDown,
  CircleAlert,
  Ellipsis,
  Link2,
  MessageSquare,
  Monitor,
  Keyboard,
  Moon,
  PenLine,
  Plus,
  Sparkles,
  Stethoscope,
  Trash2,
  X,
} from 'lucide-react';
import { Access } from './Access.tsx';
import { AgentIcon } from './AgentIcon.tsx';
import type { Client } from './client.ts';
import { useAttempt, useNarrow, useReturnFocus, useStored } from './hooks.ts';
import { otherOf, type Link } from './links.ts';
import { DiagnosticsSection, Log, Report } from './Diagnostics.tsx';
import {
  AddElasticMachine,
  ElasticMachinePage,
  ManagedMachinesSection,
  ScalableMachinesSection,
  type ElasticTarget,
} from './ElasticSettings.tsx';
import { MachineMap } from './MachineMap.tsx';
import {
  AddMachine,
  RemoveMachine,
  RenameMachine,
  StateWord,
  useLinks,
  workingOn,
  WorksWith,
} from './Machines.tsx';
import { MachineIcon } from './places.tsx';
import { ProviderRows } from './ProviderMark.tsx';
import { clientOf, Providers, type Place } from './Providers.tsx';
import { ConnectionBanner, NotInstalled, useInstall } from './Service.tsx';
import {
  Button,
  IconButton,
  MenuItem,
  Segments,
  Spin,
  Toggle,
  WithCode,
} from './ui.tsx';
import { Dot } from './When.tsx';
import { ResetAll, ShortcutsSection } from './Shortcuts.tsx';
import { useSync } from './Sync.tsx';
import { WhatsNewSection } from './WhatsNew.tsx';
import { agentName, capital, count, dayAndTime, listOf } from './words.ts';
import { useWorld } from './world.ts';
import { computer } from './computer.ts';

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
  const [renaming, setRenaming] = useState(false);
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
    ? `Run \`agent-kit update --all\` on this ${computer()}`
    : capital(
        [
          local && `This ${computer()}`,
          client.connection.ssh &&
            `via SSH (${client.connection.ssh.target}${client.connection.ssh.remotePort !== 4780 ? `:${client.connection.ssh.remotePort}` : ''})`,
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
        <DropdownMenu>
          <DropdownMenu.Trigger asChild>
            <IconButton icon={Ellipsis} label={`Actions for ${name}`} />
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end" className="min-w-[180px]">
            <MenuItem
              icon={PenLine}
              disabled={state !== 'online'}
              onSelect={() => setRenaming(true)}
            >
              Rename…
            </MenuItem>
            {(others || !local) && (
              <MenuItem
                icon={Link2}
                disabled={state !== 'online'}
                onSelect={onConnect}
              >
                Works with…
              </MenuItem>
            )}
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
      </div>
      {renaming && (
        <RenameMachine
          client={client}
          clients={clients}
          onClose={() => setRenaming(false)}
        />
      )}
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

const notConnected = (names: string[]) =>
  `${listOf(names)} ${names.length > 1 ? 'are' : 'is'} not connected`;
/**
 * For every machine, also those that are away. What one refuses, the others do
 * not get either, so the ones that can answer come first.
 */
const setAll = async (clients: Client[], change: Partial<Values>) => {
  const online = (client: Client) => client.state === 'online';
  for (const client of clients.filter(online)) await client.set(change);
  for (const client of clients.filter((c) => !online(c)))
    await client.set(change);
};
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
      await attempt(setAll(clients, { maxTurnsAlone }));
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

/** First words at first: a model sends the message to its provider. */
function Titles({ clients }: { clients: Client[] }) {
  const attempt = useAttempt();
  const online = clients.filter((c) => c.state === 'online');
  const settings = online[0]?.machine?.settings;
  const chosen = settings?.titleModel ?? null;
  // An older service has no such setting.
  const old = online.filter(
    (c) => !('titleModel' in (c.machine?.settings ?? {}))
  );
  // The choice goes to every machine, so it offers the models of each.
  const agents: { kind: AgentKind; models: (Model & { on: string[] })[] }[] =
    [];
  for (const client of online)
    for (const agent of client.machine?.agents ?? []) {
      if (!agent.titles || agent.problem) continue;
      let mine = agents.find((a) => a.kind === agent.kind);
      if (!mine) agents.push((mine = { kind: agent.kind, models: [] }));
      for (const model of agent.models) {
        const known = mine.models.find((m) => m.id === model.id);
        if (known) known.on.push(client.name);
        else mine.models.push({ ...model, on: [client.name] });
      }
    }
  const missing = (on: string[]) =>
    online.map((c) => c.name).filter((name) => !on.includes(name));
  const nameOf = (value: TitleModel | null) => {
    if (!value) return 'First words';
    const agent = agents.find((a) => a.kind === value.agent);
    return value.model === null
      ? `${agentName(value.agent)} default`
      : (agent?.models.find((m) => m.id === value.model)?.name ?? value.model);
  };
  const choose = (value: TitleModel | null) =>
    void attempt(setAll(clients, { titleModel: value }));
  const same = (value: TitleModel) =>
    chosen?.agent === value.agent && chosen.model === value.model;
  return (
    <div className="flex items-center gap-4 px-3.5 py-3">
      <div className="flex min-w-0 flex-1 flex-col">
        <span id="titles" className="font-medium">
          Titles
        </span>
        <span className="text-xs text-muted-foreground">
          {old.length
            ? `Update Agent Kit on ${listOf(old.map((c) => c.name))} to choose a model.`
            : chosen
              ? `${nameOf(chosen)} reads the first message and writes the title. The message goes to ${agentName(chosen.agent)}, and it uses a little of your plan.`
              : "A model reads the first message and writes the title. The message goes to that model's provider, and it uses a little of your plan."}
        </span>
      </div>
      <DropdownMenu>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            aria-label={`Titles: ${nameOf(chosen)}`}
            disabled={!settings || old.length > 0}
            className="field w-[184px] shrink-0 justify-between"
          >
            <span className="flex min-w-0 items-center gap-2">
              {chosen && <AgentIcon kind={chosen.agent} />}
              <span className="truncate">{nameOf(chosen)}</span>
            </span>
            <ChevronDown
              size={14}
              strokeWidth={1.75}
              className="text-muted-foreground"
            />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end" className="w-[248px]">
          <MenuItem chosen={!chosen} onSelect={() => chosen && choose(null)}>
            First words
          </MenuItem>
          {agents.map((agent) => (
            <Fragment key={agent.kind}>
              <DropdownMenu.Separator />
              {agent.models.map((model) => {
                const value = { agent: agent.kind, model: model.id };
                return (
                  <MenuItem
                    key={model.id}
                    chosen={same(value)}
                    note={/haiku/i.test(model.name) ? 'Recommended' : undefined}
                    about={
                      missing(model.on).length > 0 &&
                      `Not on ${listOf(missing(model.on))}: first words there.`
                    }
                    onSelect={() => !same(value) && choose(value)}
                  >
                    <span className="flex items-center gap-2">
                      <AgentIcon kind={agent.kind} />
                      {model.name}
                    </span>
                  </MenuItem>
                );
              })}
            </Fragment>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu>
    </div>
  );
}

/** Off at first: it spends the subscription with nobody there. */
function AfterLimit({ clients }: { clients: Client[] }) {
  const { openLimits } = useWorld();
  const attempt = useAttempt();
  const online = clients.filter((c) => c.state === 'online');
  const on = online[0]?.machine?.settings.continueAfterLimit ?? false;
  const busy = useRef(false);
  const change = async () => {
    if (busy.current) return;
    busy.current = true;
    await attempt(setAll(clients, { continueAfterLimit: !on }));
    busy.current = false;
  };
  return (
    <div className="flex items-center gap-4 border-t px-3.5 py-3">
      <div className="flex min-w-0 flex-1 flex-col">
        <span id="after-limit" className="font-medium">
          Continue after a limit by itself
        </span>
        <span className="text-xs text-muted-foreground">
          A thread that stopped at a limit continues after the reset. This uses
          your subscription while you are away.{' '}
          <button type="button" className="text-link" onClick={openLimits}>
            See limits
          </button>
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
  threads: { title: 'Threads', icon: MessageSquare },
  alone: { title: 'Working alone', icon: Moon },
  shortcuts: { title: 'Shortcuts', icon: Keyboard },
  diagnostics: { title: 'Diagnostics', icon: Stethoscope },
  whatsNew: { title: "What's new", icon: Sparkles },
};
export type Section = keyof typeof SECTIONS;
/** Where it opens. `add` is the page that adds a machine. */
export type Start = Section | 'add' | Place;

const VIEWS = [
  { key: 'map', text: 'Map' },
  { key: 'list', text: 'List' },
];

/** A panel over the window. What is behind it goes on. */
export function Settings({
  clients,
  start,
  startKey,
  version,
  unseenWhatsNew,
  onSeenWhatsNew,
  onSection,
  onChanged,
  onOverview,
  onClose,
}: {
  clients: Client[];
  start: Start;
  startKey?: number;
  version: string;
  unseenWhatsNew?: boolean;
  onSeenWhatsNew: () => void;
  /** Closes Settings and opens the overview of all machines. */
  onOverview: () => void;
  /** Says which section is open, to begin there the next time. */
  onSection: (section: Section) => void;
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const [section, setSection] = useState<Section>(
    start === 'add'
      ? 'machines'
      : typeof start === 'object'
        ? 'providers'
        : start
  );
  useEffect(() => onSection(section), [onSection, section]);
  /** A page inside Machines: adding one, who has access, works with, or an elastic/managed machine. */
  const [page, setPage] = useState<
    | 'add'
    | 'access'
    | {
        kind: 'add-elastic';
        elasticKind?: 'scalable' | 'managed';
        host?: Client;
      }
    | { kind: 'elastic'; target: ElasticTarget }
    | Client
    | null
  >(start === 'add' ? 'add' : null);
  const typed = useRef(false);
  const onTyped = useCallback((is: boolean) => void (typed.current = is), []);
  /** A page inside Diagnostics: the report, or the log of one machine. */
  const [diagnosis, setDiagnosis] = useState<'report' | Client | null>(null);
  const back = () => {
    setPage(null);
    setDiagnosis(null);
  };
  const [place, setPlace] = useState<Place>(
    typeof start === 'object' ? start : { machine: null, kind: null }
  );
  // Keep section/page in sync when a menu command targets another section while Settings is open.
  const prevStart = useRef({ start, startKey });
  useEffect(() => {
    if (
      prevStart.current.start === start &&
      prevStart.current.startKey === startKey
    )
      return;
    prevStart.current = { start, startKey };
    setSection(
      start === 'add'
        ? 'machines'
        : typeof start === 'object'
          ? 'providers'
          : start
    );
    setPage(start === 'add' ? 'add' : null);
    setDiagnosis(null);
    if (typeof start === 'object') setPlace(start);
  }, [start, startKey]);
  const shown = clientOf(clients, place);
  const sync = useSync(clients, shown, place.kind);
  const openProvider = (client: Client, kind: AgentKind) => {
    back();
    setPlace({ machine: client.connection.id, kind });
    setSection('providers');
  };
  const { busy, failure, install } = useInstall(() => void onChanged());
  const isHere = clients.some((c) => c.local);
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
  const returnFocus = useReturnFocus();

  // The service looks only now and then whether a program is still signed in.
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
    pageTitle =
      page === 'add'
        ? 'Add a machine'
        : page === 'access'
          ? 'Who has access'
          : 'kind' in page
            ? page.kind === 'add-elastic'
              ? page.elasticKind === 'managed'
                ? 'Add managed machine'
                : 'Add scalable machine'
              : (page.target.client.elasticMachines.get(page.target.machine.id)
                  ?.name ?? page.target.machine.name)
            : `${page.name} works with`;
  }
  if (section === 'diagnostics' && diagnosis) {
    parents.push([title, back]);
    pageTitle = diagnosis === 'report' ? 'Report' : `Log of ${diagnosis.name}`;
  }
  if (section === 'providers' && place.kind) {
    parents.push([
      title,
      () => setPlace({ machine: place.machine, kind: null }),
    ]);
    pageTitle = agentName(place.kind);
    // Models are there only while the machine answers.
    const models = place.page === 'models' && shown?.state === 'online';
    if (models || place.page === 'signin') {
      parents.push([pageTitle, () => setPlace({ ...place, page: undefined })]);
      pageTitle = models ? 'Models' : `Sign in on ${shown?.name}`;
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content
        className="panel h-[min(640px,100vh-96px)] w-[min(880px,100vw-64px)] max-w-none bg-background p-0 max-[759px]:h-[min(640px,100vh-64px)] max-[759px]:w-[calc(100vw-32px)]"
        onCloseAutoFocus={returnFocus}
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
                  setPlace({ machine: place.machine, kind: null });
                }}
              >
                <Icon
                  size={16}
                  strokeWidth={1.75}
                  className={key === section ? '' : 'text-muted-foreground'}
                />
                {title}
                {key === 'whatsNew' && unseenWhatsNew && (
                  <span className="ml-auto flex items-center">
                    <Dot kind="unread" text="Unread release notes" />
                  </span>
                )}
              </button>
            );
          })}
          <span
            className="panel-version"
            aria-label={`Agent Kit version ${version}`}
          >
            v{version}
          </span>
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
          {section === 'machines' && !page && (
            <Button small kind="quiet" onClick={() => setPage('access')}>
              Who has access
            </Button>
          )}
          {section === 'machines' && !page && !narrow && (
            <Segments
              label="View"
              options={VIEWS}
              value={view}
              onChange={setView}
            />
          )}
          {section === 'machines' && !page && !isHere && (
            <Button small kind="second" disabled={busy} onClick={install}>
              {busy && <Spin />}
              Set up this {computer()}
            </Button>
          )}
          {section === 'machines' && !page && (
            <Button small kind="second" onClick={() => setPage('add')}>
              <Plus size={14} strokeWidth={1.75} />
              Add a machine
            </Button>
          )}
          {section === 'providers' && !place.page && sync.button}
          {section === 'shortcuts' && <ResetAll clients={clients} />}
          {section === 'diagnostics' && !diagnosis && (
            <Button small kind="second" onClick={() => setDiagnosis('report')}>
              Copy report
            </Button>
          )}
          <IconButton icon={X} label="Close" onClick={onClose} />
        </div>
        <div className="panel-body" data-map={map || undefined}>
          {section === 'machines' && !page && !isHere && failure && (
            <div className={`problem ${map ? 'm-4' : 'mb-4'}`}>
              <CircleAlert
                size={16}
                strokeWidth={1.75}
                className="mt-px shrink-0 text-destructive-text"
              />
              <NotInstalled
                what={`This ${computer()} was not set up`}
                failure={failure}
              />
            </div>
          )}
          {page === 'add' ? (
            <AddMachine
              clients={clients}
              onAdded={onChanged}
              onTyped={onTyped}
              onClose={back}
            />
          ) : page === 'access' ? (
            <Access clients={clients} onWorksWith={setPage} />
          ) : page && 'kind' in page ? (
            page.kind === 'add-elastic' ? (
              <AddElasticMachine
                key={page.elasticKind ?? 'scalable'}
                clients={clients}
                kind={page.elasticKind ?? 'scalable'}
                initialHost={page.host}
                onCreated={(target) => setPage({ kind: 'elastic', target })}
                onTyped={onTyped}
                onClose={back}
              />
            ) : (
              <ElasticMachinePage
                key={`${page.target.client.connection.id}:${page.target.machine.id}`}
                target={page.target}
                onTyped={onTyped}
                onDeleted={back}
              />
            )
          ) : page ? (
            <WorksWith client={page} clients={clients} onClose={back} />
          ) : map ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <MachineMap
                clients={clients}
                links={links}
                escape={escape}
                onAdd={() => setPage('add')}
                onChanged={onChanged}
                onProvider={openProvider}
                onLeave={onClose}
              />
              {clients.some(
                (c) => c.state === 'online' && c.machine?.elastic
              ) && (
                <div className="flex items-center justify-between gap-3 border-t bg-background px-4 py-2 text-xs text-muted-foreground">
                  <span>
                    {(() => {
                      const allElastic = clients.flatMap((c) =>
                        c.state === 'online'
                          ? (c.machine?.elasticMachines ?? [])
                          : []
                      );
                      const managedCount = allElastic.filter(
                        (m) => m.kind === 'managed'
                      ).length;
                      const scalableCount = allElastic.length - managedCount;
                      return `${managedCount} managed · ${scalableCount} scalable`;
                    })()}
                  </span>
                  <div className="flex items-center gap-2">
                    <Button small kind="quiet" onClick={() => setView('list')}>
                      View list
                    </Button>
                    <Button
                      small
                      kind="second"
                      onClick={() =>
                        setPage({
                          kind: 'add-elastic',
                          elasticKind: 'managed',
                          host: clients.find(
                            (c) => c.state === 'online' && c.machine?.elastic
                          ),
                        })
                      }
                    >
                      <Plus size={12} strokeWidth={1.75} />
                      Add managed machine
                    </Button>
                    <Button
                      small
                      kind="second"
                      onClick={() =>
                        setPage({
                          kind: 'add-elastic',
                          elasticKind: 'scalable',
                          host: clients.find(
                            (c) => c.state === 'online' && c.machine?.elastic
                          ),
                        })
                      }
                    >
                      <Plus size={12} strokeWidth={1.75} />
                      Add scalable machine
                    </Button>
                  </div>
                </div>
              )}
            </div>
          ) : section === 'machines' ? (
            <>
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
              <ManagedMachinesSection
                clients={clients}
                onAdd={(host) =>
                  setPage({ kind: 'add-elastic', elasticKind: 'managed', host })
                }
                onOpen={(target) => setPage({ kind: 'elastic', target })}
              />
              <ScalableMachinesSection
                clients={clients}
                onAdd={(host) =>
                  setPage({
                    kind: 'add-elastic',
                    elasticKind: 'scalable',
                    host,
                  })
                }
                onOpen={(target) => setPage({ kind: 'elastic', target })}
              />
            </>
          ) : section === 'diagnostics' ? (
            diagnosis === 'report' ? (
              <Report clients={clients} />
            ) : diagnosis ? (
              <Log client={diagnosis} />
            ) : (
              <DiagnosticsSection
                clients={clients}
                onLog={setDiagnosis}
                onProvider={openProvider}
                onOverview={onOverview}
                onChanged={onChanged}
              />
            )
          ) : section === 'shortcuts' ? (
            <ShortcutsSection clients={clients} />
          ) : section === 'whatsNew' ? (
            <WhatsNewSection version={version} onSeen={onSeenWhatsNew} />
          ) : section === 'providers' ? (
            <Providers
              clients={clients}
              place={place}
              note={sync.result}
              onPlace={setPlace}
              onLeave={onClose}
            />
          ) : (
            <div className="flex flex-col gap-2.5">
              <div className="card">
                {section === 'threads' ? (
                  <Titles clients={clients} />
                ) : (
                  <>
                    <Turns clients={clients} onTyped={onTyped} />
                    <AfterLimit clients={clients} />
                  </>
                )}
              </div>
              <Note>
                {away.length === clients.length
                  ? `${notConnected(away)}.`
                  : `Saved at once${clients.length > 1 ? ', on every machine' : ''}.`}
                {away.length > 0 &&
                  away.length < clients.length &&
                  ` ${listOf(away)} ${away.length > 1 ? 'get it when they are' : 'gets it when it is'} back.`}
              </Note>
            </div>
          )}
        </div>
      </Dialog.Content>
    </Dialog>
  );
}
