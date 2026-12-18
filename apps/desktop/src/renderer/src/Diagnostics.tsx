import { useEffect, useState } from 'react';
import {
  PROTOCOL_VERSION,
  type AgentKind,
  type Diagnostics as Facts,
} from '@agent-kit/protocol';
import { Check, CircleAlert, Copy } from 'lucide-react';
import type { Client } from './client.ts';
import { RemoveMachine } from './Machines.tsx';
import { MachineIcon } from './places.tsx';
import { Button, CopyButton, Spin, useCopied, WithCode } from './ui.tsx';
import { agentName, clock, dayAndTime } from './words.ts';
import { computer } from './computer.ts';

// What goes wrong on each machine, in words, and a report that can be passed
// on because only fixed facts are in it.

/** The machines of the window, also for its page that comes when it fails. */
export const known: { clients: Client[] } = { clients: [] };

const GB = 1024 ** 3;
const MB = 1024 ** 2;
/** Less than this is short. */
const SHORT_DISK = 10 * GB;
const SHORT_MEMORY = 0.05;
/** An end that is older than this is not worth a line any more. */
const RECENT_MS = 24 * 60 * 60_000;

const REASONS = {
  name: 'Its name is not known. Is Tailscale on here?',
  silent: 'It does not answer. It sleeps or is off.',
  refused: 'The computer answers, Agent Kit does not run there.',
  other: 'Tailscale there does not pass requests on.',
  answers: 'It answers again. The app connects in a moment.',
} as const;
type Reason = keyof typeof REASONS;

type Act =
  | { code: string }
  | { open: 'providers'; kind: AgentKind }
  | { open: 'overview' }
  | { open: 'remove' }
  | { open: 'log' };
interface Problem {
  text: string;
  act?: Act;
}

/** Asks each machine that answers what it knows. Null where it cannot say. */
function useFacts(clients: Client[]) {
  const [facts, setFacts] = useState(new Map<string, Facts | null>());
  const [reasons, setReasons] = useState(new Map<string, Reason>());
  const online = clients
    .filter((c) => c.state === 'online')
    .map((c) => c.connection.id)
    .join();
  const away = clients
    .filter((c) => c.state === 'offline')
    .map((c) => c.connection.id)
    .join();
  useEffect(() => {
    for (const client of clients.filter((c) => c.state === 'online'))
      void factsOf(client).then((one) =>
        setFacts((all) => new Map(all).set(client.connection.id, one))
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when one comes or goes
  }, [online]);
  useEffect(() => {
    for (const client of clients.filter(
      (c) => c.state === 'offline' && Boolean(c.connection.url)
    ))
      void window.desktop
        .reasonOf(client.connection.url)
        .then((reason) =>
          setReasons((all) => new Map(all).set(client.connection.id, reason))
        );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when one comes or goes
  }, [away]);
  return { facts, reasons };
}

const factsOf = (client: Client) =>
  client.call<Facts>('GET', 'diagnostics', undefined, 10_000).then(
    // An older service does not know the question.
    (facts) => (facts && 'version' in facts ? facts : null),
    () => null
  );

const gb = (bytes: number) =>
  `${bytes >= 10 * GB ? Math.round(bytes / GB) : Math.round((bytes / GB) * 10) / 10} GB`;

function problemsOf(
  client: Client,
  facts: Facts | null | undefined,
  reason: Reason | undefined
): Problem[] {
  const { state, older, local } = client;
  if (state === 'offline') {
    if (client.connection.ssh && !client.connection.url) {
      return [
        {
          text: `The SSH tunnel to ${client.connection.ssh.target} is not connected. Check that the host is awake and reachable with ssh.`,
        },
      ];
    }
    return [
      reason === 'refused'
        ? {
            text: local ? 'Agent Kit does not run here.' : REASONS.refused,
            act: { code: 'agent-kit service start' },
          }
        : { text: reason ? REASONS[reason] : REASONS.silent },
    ];
  }
  if (state === 'refused')
    return [
      {
        text: 'It does not accept this app any more.',
        act: { open: 'remove' },
      },
    ];
  if (state === 'mismatch')
    return [
      older === 'app'
        ? { text: 'This app is too old for it. Update this app.' }
        : {
            text: 'Its version is too old for this app.',
            act: { code: 'agent-kit update --all' },
          },
    ];
  if (!facts) return [];
  const problems: Problem[] = [];
  const ended = facts.endedUnexpectedly;
  if (ended && Date.now() - ended < RECENT_MS)
    problems.push({
      text: `It ended unexpectedly ${dayAndTime(ended)} and runs again.`,
    });
  for (const agent of facts.agents)
    if (agent.installed && agent.on && !agent.signedIn)
      problems.push({
        text: `${agentName(agent.kind as AgentKind)}: not signed in.`,
        act: { open: 'providers', kind: agent.kind as AgentKind },
      });
  if (facts.diskFree !== null && facts.diskFree < SHORT_DISK)
    problems.push({
      text: `Disk is short: ${gb(facts.diskFree)} free.`,
      act: { open: 'overview' },
    });
  if (facts.memory.free / facts.memory.total < SHORT_MEMORY)
    problems.push({
      text: `Memory is short: ${gb(facts.memory.free)} of ${gb(facts.memory.total)} free.`,
      act: { open: 'overview' },
    });
  return problems;
}

const sinceText = (time: number) => {
  const text = dayAndTime(time);
  // `on 7 December at 09:12` reads better as `since 7 December`.
  return text.startsWith('on ') ? text.slice(3).replace(/ at .*/, '') : text;
};

function aboutOf(client: Client, facts: Facts | null | undefined) {
  const { state, local, lastSeen, machine } = client;
  const version = facts?.version ?? machine?.version;
  if (state === 'online')
    return [
      local && `This ${computer()}`,
      version &&
        `${local ? 'version' : 'Version'} ${version}${facts ? `, running since ${sinceText(facts.startedAt)}` : ''}`,
    ]
      .filter(Boolean)
      .join(' · ');
  if (state === 'mismatch') return 'Speaks another version than this app';
  if (state === 'refused') return 'Does not accept this app';
  return lastSeen ? `Last seen ${dayAndTime(lastSeen)}` : 'Not seen yet';
}

/** Worst first: away, then with problems, then what works. */
const rank = (client: Client, problems: Problem[]) =>
  client.state !== 'online' ? 0 : problems.length ? 1 : 2;

export function DiagnosticsSection({
  clients,
  onLog,
  onProvider,
  onOverview,
  onChanged,
}: {
  clients: Client[];
  onLog: (client: Client) => void;
  onProvider: (client: Client, kind: AgentKind) => void;
  onOverview: () => void;
  onChanged: () => Promise<void>;
}) {
  const { facts, reasons } = useFacts(clients);
  const [removing, setRemoving] = useState<Client | null>(null);
  const [app, setApp] = useState<string | null>(null);
  useEffect(() => {
    window.desktop.appVersion().then(setApp, () => {});
  }, []);
  const rows = clients
    .map((client) => {
      const id = client.connection.id;
      const problems = problemsOf(client, facts.get(id), reasons.get(id));
      return { client, problems, about: aboutOf(client, facts.get(id)) };
    })
    .sort((a, b) => rank(a.client, a.problems) - rank(b.client, b.problems));
  const button = (client: Client, act: Act | undefined) =>
    !act ? null : 'code' in act ? (
      <code className="flex shrink-0 items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-xs">
        {act.code}
        <CopyButton text={act.code} label="Copy the command" />
      </code>
    ) : (
      <Button
        small
        kind="second"
        onClick={() =>
          act.open === 'providers'
            ? onProvider(client, act.kind)
            : act.open === 'overview'
              ? onOverview()
              : act.open === 'remove'
                ? setRemoving(client)
                : onLog(client)
        }
      >
        {act.open === 'providers'
          ? 'Open Providers'
          : act.open === 'overview'
            ? 'Open Overview'
            : act.open === 'remove'
              ? 'Remove machine'
              : 'Show log'}
      </Button>
    );
  return (
    <>
      <ul className="card" aria-label="Machines">
        {rows.map(({ client, problems, about }) => (
          <li
            key={client.connection.id}
            aria-label={client.name}
            className="flex flex-col gap-2 border-t px-3.5 py-3 first:border-t-0"
          >
            <div className="flex items-center gap-2.5">
              <MachineIcon client={client} size={16} />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">{client.name}</span>
                <span className="text-xs text-muted-foreground">{about}</span>
              </div>
              {client.state === 'online' && !problems.length && (
                <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                  <i className="h-2 w-2 rounded-full bg-success" />
                  Works
                </span>
              )}
              {client.state === 'online' && (
                <Button small kind="quiet" onClick={() => onLog(client)}>
                  Show log
                </Button>
              )}
            </div>
            {problems.map(({ text, act }) => (
              <div
                key={text}
                className="flex min-h-[26px] items-center gap-2 pl-[26px] text-[13px]"
              >
                <CircleAlert
                  size={14}
                  strokeWidth={1.75}
                  className="shrink-0 text-warning-text"
                />
                <span className="min-w-0 flex-1">{text}</span>
                {button(client, act)}
              </div>
            ))}
          </li>
        ))}
      </ul>
      {app && (
        <p className="px-1 text-xs text-muted-foreground">
          This app: version {app} · protocol {PROTOCOL_VERSION}
        </p>
      )}
      {removing && (
        <RemoveMachine
          client={removing}
          onRemoved={onChanged}
          onClose={() => setRemoving(null)}
        />
      )}
    </>
  );
}

/** The last lines of the log of one machine. */
export function Log({ client }: { client: Client }) {
  const [lines, setLines] = useState<string[] | 'old' | 'away' | null>(null);
  const online = client.state === 'online';
  useEffect(() => {
    if (!online) return setLines('away');
    let current = true;
    client
      .call<{ lines?: string[] }>('GET', 'log?lines=200', undefined, 10_000)
      .then(
        (answer) => current && setLines(answer?.lines ?? 'old'),
        (error: { status?: number }) =>
          current && setLines(error.status === 404 ? 'old' : 'away')
      );
    return () => void (current = false);
  }, [client, online]);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <p className="text-xs text-muted-foreground">
        The log can contain folder names and error texts. To pass something on,
        use Copy report.
      </p>
      {lines === null ? (
        <Spin />
      ) : lines === 'away' ? (
        <p className="text-[13px]">
          <WithCode
            text={`${client.name} does not answer. Run \`agent-kit logs\` there.`}
          />
        </p>
      ) : lines === 'old' ? (
        <p className="text-[13px]">
          Update Agent Kit on {client.name} to see its log.
        </p>
      ) : (
        <pre
          className="card min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all px-3 py-2.5 font-mono text-xs leading-[18px]"
          tabIndex={0}
          aria-label={`Log of ${client.name}`}
        >
          {lines.length ? lines.join('\n') : 'The log is empty.'}
        </pre>
      )}
    </div>
  );
}

const SYSTEMS: Record<string, string> = {
  Darwin: 'macOS',
  Linux: 'Linux',
  Windows_NT: 'Windows',
};
const day = (time: number) =>
  new Date(time).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
  });
const second = (time: number) =>
  new Date(time).toLocaleTimeString('en-GB', { hour12: false });
const yes = (is: boolean) => (is ? 'yes' : 'no');

/** One machine in the report: never its name, folders, address or accounts. */
function partOf(client: Client, number: number, facts: Facts | null) {
  const system = facts ? facts.system.split(' ') : [];
  const kind = SYSTEMS[system[0]!] ?? system[0];
  const head = client.local
    ? `This ${computer()}`
    : `Machine ${number}${kind ? ` (${kind})` : ''}`;
  const state =
    client.state === 'offline'
      ? 'does not answer'
      : client.state === 'refused'
        ? 'does not accept this app'
        : client.state === 'mismatch'
          ? client.older === 'app'
            ? 'this app is too old'
            : 'service too old'
          : client.state === 'connecting'
            ? 'connecting'
            : null;
  if (state || !facts) return [head, `  State: ${state ?? 'answers'}`];
  const problems = problemsOf(client, facts, undefined);
  const words = [
    problems.some((p) => p.text.includes('unexpectedly')) &&
      'ended unexpectedly',
    problems.some((p) => p.text.includes('signed in')) &&
      'provider needs sign-in',
    problems.some((p) => p.text.startsWith('Disk')) && 'disk short',
    problems.some((p) => p.text.startsWith('Memory')) && 'memory short',
  ].filter(Boolean);
  const name = (kind: string) => agentName(kind as AgentKind).padEnd(12) + ' ';
  const lines = [
    head,
    `  ${[kind === 'macOS' ? 'macOS' : kind, system[1]].filter(Boolean).join(' ')}, service ${facts.version}, running since ${day(facts.startedAt)} ${clock(facts.startedAt)}`,
    `  State: ${words.length ? words.join(', ') : 'works'}`,
    ...facts.agents.map((a) =>
      a.installed
        ? `  ${name(a.kind)}${(a.version ?? '').padEnd(10)} installed yes, signed in ${yes(a.signedIn)}, on ${yes(a.on)}`
        : `  ${name(a.kind)}${''.padEnd(10)} installed no`
    ),
    `  Threads ${facts.threads}, working ${facts.working}, waiting ${facts.waiting}, linked machines ${facts.peers}, waiting messages ${facts.outbox}`,
    `  Database ${Math.round(facts.databaseBytes / MB)} MB, log ${Math.round(facts.logBytes / MB)} MB, memory ${gb(facts.memory.total - facts.memory.free).replace(' GB', '')} of ${gb(facts.memory.total)}${facts.diskFree === null ? '' : `, disk ${gb(facts.diskFree)} free`}`,
  ];
  if (facts.events.length)
    lines.push(
      '  Last events',
      ...facts.events.map(
        (e) =>
          `  ${second(e.at)} ${[e.kind, e.agent, e.code, e.place, e.times && `${e.times} times`].filter(Boolean).join(' · ')}`
      )
    );
  return lines;
}

/** A report of all machines, with fixed facts only. */
export async function reportOf(clients: Client[]) {
  const [version, all] = await Promise.all([
    window.desktop.appVersion().catch(() => 'unknown'),
    Promise.all(
      clients.map((c) =>
        c.state === 'online' ? factsOf(c) : Promise.resolve(null)
      )
    ),
  ]);
  const now = Date.now();
  // This Mac first, the others numbered from 2 in the order of the app.
  const order = [...clients].sort((a, b) => Number(b.local) - Number(a.local));
  let number = clients.some((c) => c.local) ? 1 : 0;
  const parts = order.map((client) =>
    partOf(
      client,
      client.local ? 1 : ++number,
      all[clients.indexOf(client)] ?? null
    ).join('\n')
  );
  return [
    `Agent Kit report, ${new Date(now).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}, ${clock(now)}\nApp ${version}, protocol ${PROTOCOL_VERSION}`,
    ...parts,
  ].join('\n\n');
}

/** The report first shown, then copied. */
export function Report({ clients }: { clients: Client[] }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    void reportOf(clients).then(setText);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it opens
  }, []);
  const { copied, copy } = useCopied(text ?? '');
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">
          Nothing is sent anywhere. Names, folders, addresses, accounts and
          texts are not in it.
        </p>
        <Button small disabled={!text} onClick={copy}>
          {copied ? (
            <Check size={14} strokeWidth={1.75} />
          ) : (
            <Copy size={14} strokeWidth={1.75} />
          )}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      {text === null ? (
        <Spin />
      ) : (
        <pre
          className="card min-h-0 flex-1 overflow-auto whitespace-pre-wrap px-3 py-2.5 font-mono text-xs leading-[18px]"
          tabIndex={0}
          aria-label="Report"
        >
          {text}
        </pre>
      )}
    </div>
  );
}

/** For the page that comes when the window fails. */
export function CopyReport() {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      kind="second"
      onClick={() =>
        void reportOf(known.clients)
          .then((text) => navigator.clipboard.writeText(text))
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
      }
    >
      {copied ? 'Copied' : 'Copy report'}
    </Button>
  );
}
