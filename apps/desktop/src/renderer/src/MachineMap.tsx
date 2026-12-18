import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MutableRefObject,
  type PointerEvent,
  type ReactNode,
} from 'react';
import type { AgentKind } from '@agent-kit/protocol';
import { DropdownMenu } from '@agent-kit/ui';
import {
  AppWindow,
  Laptop,
  Link2,
  Monitor,
  Plus,
  Unlink,
  X,
} from 'lucide-react';
import { isOlder, type Client } from './client.ts';
import { APP, layOut, otherOf, type Link } from './links.ts';
import {
  obstacle,
  RemoveMachine,
  RenameMachine,
  StateWord,
  workingOn,
  type Links,
} from './Machines.tsx';
import { MachineIcon } from './places.tsx';
import {
  ProviderMark,
  providerLabel,
  ProviderRows,
  providersOf,
  providerWords,
} from './ProviderMark.tsx';
import { ConnectionBanner, UpdateService } from './Service.tsx';
import {
  Button,
  CopyButton,
  IconButton,
  MenuItem,
  Spin,
  WithCode,
} from './ui.tsx';
import { agentName, capital, count, dayAndTime, listOf } from './words.ts';
import { keyOf, useWorld } from './world.ts';
import { computer } from './computer.ts';

// The machines as a map: the app, the machines it reaches, and who works with
// whom. Everything on it can also be done in the list.

type Selected = { machine: string } | { link: string; from: string };

const idOf = (client: Client) => client.connection.id;

/** Why `other` cannot be connected with `client` now, for a narrow place. */
const reasonFor = (client: Client, other: Client, links: Link[]) => {
  const link = links.find(
    (l) => [l.a, l.b].includes(client) && [l.a, l.b].includes(other)
  );
  if (link && link.state !== 'half') return `Already works with ${client.name}`;
  if (other.state === 'mismatch') return 'Update needed';
  if (other.state !== 'online') return 'Offline, cannot be connected now';
  return obstacle(other, '') ? 'Others cannot reach it' : null;
};

const awayText = ({ state, local, lastSeen, older }: Client) => {
  switch (state) {
    case 'connecting':
      return 'Trying to reach it';
    case 'mismatch':
      return older === 'app' ? 'Newer than this app' : 'Older than this app';
    case 'refused':
      return 'It no longer accepts this app';
    default:
      return lastSeen
        ? `Last seen ${dayAndTime(lastSeen)}`
        : local
          ? 'Its service is not running'
          : 'Not reached yet';
  }
};

const Work = ({ client }: { client: Client }) => {
  const working = workingOn(client).length;
  return working ? (
    <span className="flex items-center gap-1.5">
      <Spin size={12} />
      {working} working
    </span>
  ) : (
    <span className="truncate">Nothing works now</span>
  );
};

export function MachineMap({
  clients,
  links: { links, joining, note, join, part },
  escape,
  onAdd,
  onChanged,
  onProvider,
  onLeave,
}: {
  clients: Client[];
  links: Links;
  /** Closes the topmost part of the map. True when there was one. */
  escape: MutableRefObject<(() => boolean) | null>;
  onAdd: () => void;
  onChanged: () => Promise<void>;
  /** Closes the settings, to show a thread. */
  onProvider: (client: Client, kind: AgentKind) => void;
  onLeave: () => void;
}) {
  const canvas = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ width: 680, height: 565 });
  const [selected, setSelected] = useState<Selected | null>(null);
  const [connecting, setConnecting] = useState(false);
  /** The one that the tab key goes to. */
  const [current, setCurrent] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ from: number; x: number; y: number }>();
  const begin = useRef({ x: 0, y: 0 });

  useLayoutEffect(() => {
    const measure = () =>
      setRoom({
        width: view.current!.clientWidth,
        height: view.current!.clientHeight,
      });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(view.current!);
    return () => observer.disconnect();
  }, []);

  // A connection that is being made is drawn already.
  const shown: (Omit<Link, 'state'> & { state: Link['state'] | 'new' })[] = [
    ...links,
  ];
  if (joining) {
    const [a, b] = joining;
    const at = shown.findIndex((l) => l.key === `${idOf(a)}|${idOf(b)}`);
    const added = { key: `${idOf(a)}|${idOf(b)}`, a, b, state: 'new' as const };
    if (at < 0) shown.push(added);
    else shown[at] = added;
  }
  const number = (client: Client) => clients.indexOf(client);
  const alone = clients.length === 1;
  const places = layOut(
    clients.length,
    shown.map(({ a, b }) => [number(a), number(b)]),
    room,
    alone
  );

  const machine =
    selected && 'machine' in selected
      ? clients.find((c) => idOf(c) === selected.machine)
      : undefined;
  const link =
    selected && 'link' in selected
      ? links.find((l) => l.key === selected.link)
      : undefined;
  const detail = Boolean(machine || link);
  const linksAt = (client: Client) =>
    links.filter((l) => l.a === client || l.b === client);

  const select = (next: Selected | null) => {
    setSelected(next);
    setConnecting(false);
  };
  const focus = (what: string, value: string) =>
    canvas.current
      ?.querySelector<
        HTMLElement | SVGElement
      >(`[data-${what}="${CSS.escape(value)}"]`)
      ?.focus();
  const remove = (gone: Link, from: string) => {
    select({ machine: from });
    focus('machine', from);
    void part(gone);
  };

  escape.current = () => {
    if (drag) setDrag(undefined);
    else if (detail) {
      focus(
        'machine',
        selected && 'link' in selected ? selected.from : idOf(machine!)
      );
      select(null);
    } else return false;
    return true;
  };
  useEffect(() => () => void (escape.current = null), [escape]);

  // With the details open there is less room, and the chosen one stays in sight.
  const chosen = machine ? idOf(machine) : (link && idOf(link.a)) || null;
  useEffect(() => {
    if (chosen)
      canvas.current
        ?.querySelector(`[data-machine="${CSS.escape(chosen)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
  }, [chosen, room.height]);

  // --- connecting by dragging

  const source = drag && clients[drag.from]!;
  const target =
    drag &&
    clients.find(
      (_, i) =>
        i !== drag.from &&
        drag.x > places.x - 8 &&
        drag.x < places.x + places.card.width + 8 &&
        drag.y > places.tops[i]! - 4 &&
        drag.y < places.tops[i]! + places.card.height + 4
    );
  const reason = target && reasonFor(source!, target, links);
  const at = (e: PointerEvent) => {
    const { left, top } = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - left, y: e.clientY - top };
  };
  const openMenu = (client: Client) => {
    setSelected({ machine: idOf(client) });
    setConnecting(!obstacle(client, ''));
  };
  const drop = () => {
    setDrag(undefined);
    if (source && target && !reason) void join(source, target);
  };

  // --- keys

  const onMachineKey = (e: KeyboardEvent, client: Client) => {
    const i = number(client);
    const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (step) focus('machine', idOf(clients[i + step] ?? client));
    else if (e.key === 'ArrowRight') {
      const [first] = linksAt(client);
      if (first) focus('link', first.key);
    } else if (e.key.toLowerCase() === 'l' && !e.metaKey && !e.ctrlKey)
      openMenu(client);
    else return;
    e.preventDefault();
  };
  const onLinkKey = (e: KeyboardEvent, here: Link) => {
    const from = selected && 'link' in selected ? selected.from : idOf(here.a);
    const mine = linksAt(clients.find((c) => idOf(c) === from)!);
    const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (step) {
      const next = mine[mine.indexOf(here) + step];
      if (next) focus('link', next.key);
    } else if (e.key === 'ArrowLeft') {
      focus('machine', from);
      select({ machine: from });
    } else if (e.key === 'Backspace' || e.key === 'Delete') remove(here, from);
    else return;
    e.preventDefault();
  };

  const dim = (here: { a: Client; b: Client; key: string }) =>
    (machine && here.a !== machine && here.b !== machine) ||
    (link && here.key !== link.key) ||
    undefined;
  const stateOf = ({ state }: Client) =>
    state === 'online'
      ? undefined
      : state === 'offline' || state === 'connecting'
        ? 'away'
        : 'problem';
  const right = places.x + places.card.width;
  const layer = { width: places.width, height: places.height };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        className="map"
        role="group"
        aria-label="Map of your machines"
        data-dragging={Boolean(drag) || undefined}
      >
        <div ref={view} className="map-view">
          <div
            ref={canvas}
            className="relative"
            style={layer}
            onClick={(e) =>
              (e.target as HTMLElement).closest('button, path') || select(null)
            }
          >
            <svg className="lines" {...layer}>
              <g aria-hidden>
                {places.lines.map((path, i) => (
                  <path
                    key={idOf(clients[i]!)}
                    className="reach"
                    data-state={stateOf(clients[i]!)}
                    d={path}
                  />
                ))}
                {alone && (
                  <path
                    className="reach"
                    data-state="away"
                    d={places.ghostLine}
                  />
                )}
              </g>
              {shown.map((each, i) => (
                <g
                  key={each.key}
                  className="link"
                  data-state={each.state}
                  data-selected={each.key === link?.key || undefined}
                  data-dim={dim(each)}
                >
                  <path className="glow" d={places.arcs[i]!.path} />
                  <path className="arc" d={places.arcs[i]!.path} />
                  {each.state !== 'new' && (
                    <path
                      className="hit"
                      d={places.arcs[i]!.path}
                      role="button"
                      tabIndex={-1}
                      data-link={each.key}
                      aria-label={linkText(each as Link)}
                      onKeyDown={(e) => onLinkKey(e, each as Link)}
                      onFocus={() =>
                        select({
                          link: each.key,
                          from:
                            current &&
                            [idOf(each.a), idOf(each.b)].includes(current)
                              ? current
                              : idOf(each.a),
                        })
                      }
                    />
                  )}
                </g>
              ))}
            </svg>
            <div
              className="map-app"
              style={{ left: places.app.x, top: places.app.y, ...APP }}
            >
              <AppWindow size={18} strokeWidth={1.75} />
              This app
            </div>
            {clients.map((client, i) => {
              const id = idOf(client);
              const box = {
                left: places.x,
                top: places.tops[i],
                ...places.card,
              };
              const refused =
                source && client !== source
                  ? reasonFor(source, client, links)
                  : null;
              return (
                <div key={id} className="map-machine" style={box}>
                  <button
                    type="button"
                    data-machine={id}
                    data-state={stateOf(client)}
                    data-fade={Boolean(refused) || undefined}
                    data-drop={(client === target && !reason) || undefined}
                    tabIndex={id === (current ?? idOf(clients[0]!)) ? 0 : -1}
                    aria-pressed={client === machine}
                    aria-label={machineText(client, linksAt(client))}
                    onClick={() => select({ machine: id })}
                    onFocus={() => setCurrent(id)}
                    onKeyDown={(e) => onMachineKey(e, client)}
                  >
                    <span className="flex items-center gap-2">
                      <MachineIcon client={client} size={16} />
                      <b className="min-w-0 flex-1 truncate font-medium">
                        {client.name}
                      </b>
                      <StateWord client={client} />
                    </span>
                    <About
                      client={client}
                      tall={places.tall}
                      refused={refused}
                    />
                  </button>
                  {!alone && !obstacle(client, '') && (
                    <span
                      className="handle"
                      data-tip="Drag to another machine to connect them"
                      data-on={client === source || undefined}
                      onPointerDown={(e) => {
                        e.currentTarget.setPointerCapture(e.pointerId);
                        begin.current = at(e);
                        setDrag({ from: i, ...begin.current });
                      }}
                      onPointerMove={(e) =>
                        drag && setDrag({ ...drag, ...at(e) })
                      }
                      onPointerCancel={() => setDrag(undefined)}
                      onPointerUp={(e) => {
                        const { x, y } = at(e);
                        const { x: x0, y: y0 } = begin.current;
                        if (!drag) return;
                        if (Math.hypot(x - x0, y - y0) > 4) return drop();
                        setDrag(undefined);
                        openMenu(client);
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Plus size={13} strokeWidth={2.25} />
                    </span>
                  )}
                </div>
              );
            })}
            {alone && (
              <button
                type="button"
                className="map-ghost"
                style={{
                  left: places.x,
                  top: places.ghost,
                  width: places.card.width,
                }}
                onClick={onAdd}
              >
                <Plus size={15} strokeWidth={1.75} />
                Add a machine
              </button>
            )}
            <svg className="lines above" {...layer} aria-hidden>
              {shown.map((each, i) => {
                const { from, to } = places.arcs[i]!;
                const open = (client: Client) => each.missing === client;
                return (
                  <g
                    key={each.key}
                    className="link"
                    data-state={each.state}
                    data-dim={dim(each)}
                  >
                    <circle
                      cx={right}
                      cy={from}
                      r={open(each.a) ? 4 : 3.5}
                      data-open={open(each.a) || undefined}
                    />
                    <circle
                      cx={right}
                      cy={to}
                      r={open(each.b) ? 4 : 3.5}
                      data-open={open(each.b) || undefined}
                    />
                  </g>
                );
              })}
              {drag && (
                <g className="link" data-state="new">
                  <path
                    className="arc"
                    d={`M${right} ${places.tops[drag.from]! + places.card.height / 2}C${right + 70} ${places.tops[drag.from]! + places.card.height / 2} ${drag.x + 50} ${drag.y} ${drag.x} ${drag.y}`}
                  />
                  <circle cx={drag.x} cy={drag.y} r={5} />
                </g>
              )}
            </svg>
          </div>
        </div>
        <Key
          clients={clients}
          links={links}
          short={detail && !note}
          say={
            source
              ? target
                ? reason
                  ? `${target.name}: ${reason}`
                  : `Drop: ${source.name} works with ${target.name}`
                : `Drag to the machine that ${source.name} works with`
              : note
          }
        />
      </div>
      {machine && (
        <MachineDetails
          key={idOf(machine)}
          client={machine}
          clients={clients}
          links={linksAt(machine)}
          connecting={connecting}
          busy={Boolean(joining)}
          onConnecting={setConnecting}
          onJoin={(other) => void join(machine, other)}
          onPart={(gone) => void part(gone)}
          onLink={({ key }) => select({ link: key, from: idOf(machine) })}
          onChanged={onChanged}
          onProvider={(kind) => onProvider(machine, kind)}
          onLeave={onLeave}
          onClose={() => escape.current?.()}
        />
      )}
      {link && (
        <LinkDetails
          link={link}
          busy={Boolean(joining)}
          onJoin={() => void join(link.a, link.b)}
          onPart={() => remove(link, (selected as { from: string }).from)}
          onClose={() => escape.current?.()}
        />
      )}
    </div>
  );
}

const linkText = ({ a, b, state }: Link) =>
  `${a.name} works with ${b.name}${state === 'half' ? ', but only on one side' : state === 'away' ? ', one of them is away' : ''}`;

/** What a screen reader says about a machine. */
const machineText = (client: Client, links: Link[]) => {
  const working = workingOn(client).length;
  return [
    client.name,
    client.state === 'online' ? 'online' : awayText(client),
    client.state === 'online' &&
      (working
        ? `${count(working, 'thread')} ${working > 1 ? 'work' : 'works'}`
        : 'nothing works now'),
    ...providersOf(client).map((p) => providerLabel(client, p.kind, p.info)),
    links.length
      ? `works with ${listOf(links.map((l) => otherOf(l, client).name))}`
      : 'works with no other machine',
  ]
    .filter(Boolean)
    .join(', ');
};

/** The lines under the name of a machine on the map. */
function About({
  client,
  tall,
  refused,
}: {
  client: Client;
  tall: boolean;
  refused: string | null;
}) {
  const online = client.state === 'online';
  const providers = providersOf(client);
  const now = refused ?? (online ? <Work client={client} /> : awayText(client));
  if (tall)
    return (
      <>
        {providers.map(({ kind, info }) => (
          <span key={kind} className="flex items-center gap-2 text-xs">
            <ProviderMark client={client} kind={kind} info={info} size={14} />
            <span className="w-[72px]">{agentName(kind)}</span>
            <span className="truncate text-muted-foreground">
              {providerWords(client, info)}
            </span>
          </span>
        ))}
        <span className="truncate text-xs text-muted-foreground">{now}</span>
      </>
    );
  return (
    <span className="flex items-center gap-2 text-xs text-muted-foreground">
      {!refused && (
        <span className="flex shrink-0 gap-2 text-foreground">
          {providers.map(({ kind, info }) => (
            <ProviderMark key={kind} client={client} kind={kind} info={info} />
          ))}
        </span>
      )}
      <span className="ml-auto min-w-0 truncate">{now}</span>
    </span>
  );
}

const Sample = ({ link, state }: { link?: boolean; state?: string }) => (
  <svg width="20" height="4" aria-hidden className="overflow-visible">
    <g className={link ? 'link' : undefined} data-state={state}>
      <path className={link ? 'arc' : 'reach'} data-state={state} d="M0 2H20" />
    </g>
  </svg>
);

/** Explains the lines that are there, or says what just happened. */
function Key({
  clients,
  links,
  short,
  say,
}: {
  clients: Client[];
  links: Link[];
  short: boolean;
  say: ReactNode;
}) {
  const all = (clients.length * (clients.length - 1)) / 2;
  return (
    <div className="map-key">
      {say ? null : short ? null : clients.length === 1 ? (
        <span>
          With a second machine, its threads appear here too, and the two can
          work with each other.
        </span>
      ) : !links.length ? (
        <span>
          Connect two machines to let their threads start and message each
          other.
        </span>
      ) : (
        <>
          <span>
            <Sample />
            This app reaches it
          </span>
          <span>
            <Sample link state="whole" />
            Works with
          </span>
          {clients.some((c) => c.state === 'offline') && (
            <span>
              <Sample state="away" />
              Offline
            </span>
          )}
          {links.some((l) => l.state === 'half') && (
            <span>
              <Sample link state="half" />
              Only one side has it
            </span>
          )}
          {clients.length > 2 &&
            links.filter((l) => l.state === 'whole').length === all && (
              <span className="ml-auto">All machines work with each other</span>
            )}
        </>
      )}
      <span role="status" className="ml-auto empty:hidden">
        {say}
      </span>
    </div>
  );
}

const Details = ({
  label,
  head,
  children,
  onClose,
}: {
  label: string;
  head: ReactNode;
  children: ReactNode;
  onClose: () => void;
}) => (
  <section className="map-details" aria-label={label}>
    <header className="flex min-h-7 items-center gap-2">
      {head}
      <IconButton icon={X} label="Close details" onClick={onClose} />
    </header>
    {children}
  </section>
);

function MachineDetails({
  client,
  clients,
  links,
  connecting,
  busy,
  onConnecting,
  onJoin,
  onPart,
  onLink,
  onChanged,
  onProvider,
  onLeave,
  onClose,
}: {
  client: Client;
  clients: Client[];
  links: Link[];
  connecting: boolean;
  busy: boolean;
  onConnecting: (open: boolean) => void;
  onJoin: (other: Client) => void;
  onPart: (link: Link) => void;
  onLink: (link: Link) => void;
  onChanged: () => Promise<void>;
  onProvider: (kind: AgentKind) => void;
  onLeave: () => void;
  onClose: () => void;
}) {
  const { open } = useWorld();
  const [removing, setRemoving] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const { name, state, machine, local, lastSeen, older } = client;
  const online = state === 'online';
  const outdated = state === 'mismatch' && older !== 'app';
  const working = workingOn(client);
  const others = clients.filter(
    (c) =>
      c !== client &&
      !links.some((l) => otherOf(l, client) === c && l.state !== 'half')
  );
  const unknown = online
    ? (machine?.peers ?? []).filter((p) => !clients.some((c) => c.name === p))
    : [];
  const blocked = obstacle(client, '');
  const address = client.connection.ssh
    ? `SSH · ${client.connection.ssh.target}${client.connection.ssh.remotePort !== 4780 ? `:${client.connection.ssh.remotePort}` : ''}`
    : new URL(machine?.address ?? client.connection.url).hostname;
  const lines: [string, ReactNode][] = [
    ['Address', address],
    [
      'Service',
      state === 'mismatch'
        ? older === 'app'
          ? 'Newer than this app'
          : 'Older than this app'
        : machine?.version &&
          `${machine.version}${isOlder(machine) ? ', from before 0.2' : ''}`,
    ],
    [
      'Now',
      online &&
        (working.length === 1 ? (
          <button
            type="button"
            className="max-w-full truncate text-info-text hover:underline"
            onClick={() => {
              onLeave();
              open(keyOf(client, working[0]!));
            }}
          >
            {working[0]!.title}
          </button>
        ) : working.length ? (
          `${working.length} threads work`
        ) : (
          'Nothing works'
        )),
    ],
    [
      'Last seen',
      state === 'offline' && lastSeen && capital(dayAndTime(lastSeen)),
    ],
  ];
  return (
    <Details
      label={`Details of ${name}`}
      onClose={onClose}
      head={
        <>
          <MachineIcon client={client} size={17} />
          <h3 className="truncate text-sm font-medium">{name}</h3>
          <StateWord client={client} />
          <span className="flex-1" />
          <Button
            small
            kind="quiet"
            disabled={state !== 'online'}
            onClick={() => setRenaming(true)}
          >
            Rename…
          </Button>
          {!local && (
            <Button small kind="quiet" onClick={() => setRemoving(true)}>
              Remove…
            </Button>
          )}
        </>
      }
    >
      <div className="cols">
        <div className="flex min-w-0 flex-col gap-2">
          <dl>
            {lines.map(
              ([term, text]) =>
                text && (
                  <div key={term}>
                    <dt>{term}</dt>
                    <dd>{text}</dd>
                  </div>
                )
            )}
          </dl>
          <ProviderRows client={client} onOpen={onProvider} />
          {online || outdated ? null : state === 'offline' && !local ? (
            <p className="text-xs text-muted-foreground">
              {client.connection.ssh
                ? 'The app tries again by itself. Is it on, and reachable over SSH?'
                : 'The app tries again by itself. Is it on, and connected to Tailscale?'}
            </p>
          ) : (
            <ConnectionBanner client={client} />
          )}
        </div>
        {outdated && local ? (
          <UpdateService client={client} />
        ) : (
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex h-7 items-center">
              <h4 className="flex-1 text-muted-foreground">Works with</h4>
              {online && clients.length > 1 && (
                <DropdownMenu open={connecting} onOpenChange={onConnecting}>
                  <DropdownMenu.Trigger asChild>
                    <Button
                      small
                      kind="second"
                      disabled={busy || Boolean(blocked) || !others.length}
                      data-tip={
                        others.length
                          ? undefined
                          : 'It works with all your machines'
                      }
                    >
                      {busy ? <Spin /> : <Link2 size={14} strokeWidth={1.75} />}
                      Connect with…
                    </Button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content align="end" className="w-[250px]">
                    {others.map((other) => (
                      <MenuItem
                        key={idOf(other)}
                        icon={other.local ? Laptop : Monitor}
                        disabled={Boolean(obstacle(other, ''))}
                        note={
                          other.state === 'mismatch'
                            ? 'Update needed'
                            : other.state !== 'online'
                              ? 'Offline'
                              : obstacle(other, '') && 'Not reachable'
                        }
                        onSelect={() => onJoin(other)}
                      >
                        {other.name}
                      </MenuItem>
                    ))}
                  </DropdownMenu.Content>
                </DropdownMenu>
              )}
            </div>
            <ul aria-label="Works with">
              {links.map((link) => {
                const other = otherOf(link, client);
                return (
                  <li key={link.key} className="flex h-7 items-center gap-2">
                    <MachineIcon client={other} size={15} />
                    <button
                      type="button"
                      className="min-w-0 flex-1 truncate text-left hover:underline"
                      onClick={() => onLink(link)}
                    >
                      {other.name}
                    </button>
                    {link.state === 'half' ? (
                      <span className="text-xs text-warning-text">
                        Only one side
                      </span>
                    ) : (
                      link.state === 'away' && (
                        <span className="text-xs text-muted-foreground">
                          {online ? 'Away' : `${other.name} says so`}
                        </span>
                      )
                    )}
                    <IconButton
                      icon={X}
                      label={`Stop working with ${other.name}`}
                      onClick={() => onPart(link)}
                    />
                  </li>
                );
              })}
              {unknown.map((peer) => (
                <li key={peer} className="flex h-7 items-center gap-2">
                  <Monitor size={15} strokeWidth={1.75} />
                  <span className="min-w-0 flex-1 truncate">{peer}</span>
                  <span className="pr-2 text-xs text-muted-foreground">
                    Not in this app
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground empty:hidden">
              {blocked && online ? (
                <WithCode text="Other machines cannot reach it. `agent-kit status` there says why." />
              ) : state === 'mismatch' ? (
                'It can be connected after the update.'
              ) : !online ? (
                `${links.length ? 'Other links' : 'The links'} of ${name} are not known while it is away.`
              ) : (
                !links.length && !unknown.length && 'No other machine'
              )}
            </p>
            {outdated && (
              <>
                <p className="mt-2.5">
                  Run this in a terminal on this {computer()}:
                </p>
                <div className="flex items-center rounded-lg bg-code py-1 pl-3 pr-1.5">
                  <code className="flex-1">agent-kit update --all</code>
                  <CopyButton text="agent-kit update --all" label="Copy" />
                </div>
              </>
            )}
          </div>
        )}
      </div>
      {removing && (
        <RemoveMachine
          client={client}
          onRemoved={onChanged}
          onClose={() => setRemoving(false)}
        />
      )}
      {renaming && (
        <RenameMachine
          client={client}
          clients={clients}
          onClose={() => setRenaming(false)}
        />
      )}
    </Details>
  );
}

function LinkDetails({
  link: { a, b, state, missing },
  busy,
  onJoin,
  onPart,
  onClose,
}: {
  link: Link;
  busy: boolean;
  onJoin: () => void;
  onPart: () => void;
  onClose: () => void;
}) {
  const half = state === 'half';
  const has = missing === a ? b : a;
  const away = [a, b].find((c) => c.state !== 'online');
  const Icon = half ? Unlink : Link2;
  return (
    <Details
      label={`${a.name} and ${b.name}`}
      onClose={onClose}
      head={
        <>
          <Icon
            size={16}
            strokeWidth={1.75}
            className={half ? 'text-warning-text' : 'text-muted-foreground'}
          />
          <h3 className="truncate text-sm font-medium">
            {a.name} and {b.name}
          </h3>
          {half && (
            <span className="text-xs text-warning-text">Only one side</span>
          )}
          <span className="flex-1" />
        </>
      }
    >
      <p className="max-w-[460px]">
        {half
          ? `${has.name} still has this link and ${missing!.name} does not. This happens when a link is removed while the other machine is away. Messages between them do not arrive.`
          : 'Threads on each can start and message threads on the other, also when this app is closed.'}
      </p>
      {!half && (
        <p className="max-w-[460px] text-muted-foreground">
          {away
            ? `${away.name} is away. Messages for it wait until it is back.`
            : 'A link always works both ways, so that an answer can come back.'}
        </p>
      )}
      <div className="mt-auto flex items-center gap-2">
        {half && (
          <Button disabled={busy} onClick={onJoin}>
            {busy && <Spin />}
            Connect again
          </Button>
        )}
        <Button kind="second" disabled={busy} onClick={onPart}>
          {half ? 'Remove it there too' : 'Remove link'}
        </Button>
        {!half && (
          <span className="text-xs text-muted-foreground">
            Threads that wait for an answer from the other side are told.
          </span>
        )}
      </div>
    </Details>
  );
}
