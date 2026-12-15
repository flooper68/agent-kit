import type { ReactNode } from 'react';
import type { AgentKind } from '@agent-kit/protocol';
import {
  ChevronRight,
  CircleAlert,
  RefreshCw,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';
import { AgentIcon } from './AgentIcon.tsx';
import type { Client } from './client.ts';
import { useNow } from './hooks.ts';
import { JobLine, ProgramButton, Updates } from './Program.tsx';
import { ProviderPage, ProviderModels } from './ProviderPage.tsx';
import { MachineIcon } from './places.tsx';
import { ConnectionBanner, NotInstalled, useInstall } from './Service.tsx';
import { SignInPage } from './SignIn.tsx';
import {
  canSignIn,
  needOf,
  setsOf,
  standing,
  tooOld,
  useCheck,
} from './standing.ts';
import { TurnSwitch } from './TurnSwitch.tsx';
import {
  Button,
  CopyButton,
  IconButton,
  Segments,
  Spin,
  WithCode,
} from './ui.tsx';
import { agentName, checkedText, dayAndTime } from './words.ts';
import { computer } from './computer.ts';

// How Claude, Codex and Antigravity are set up on each machine.

/** What the section shows: one machine, and maybe one of its providers. */
export interface Place {
  /** The connection. Null is the first machine. */
  machine: string | null;
  kind: AgentKind | null;
  page?: 'models' | 'signin';
}

/** Chooses the machine that everything below it is about. */
const Machines = ({
  clients,
  client,
  kind,
  onChange,
}: {
  clients: Client[];
  client: Client;
  kind: AgentKind | null;
  onChange: (id: string) => void;
}) => (
  <div className="sticky -top-2 z-10 -mx-1 -mt-2 bg-background px-1 pb-4 pt-2">
    <Segments
      label="Machine"
      className="machine-tabs"
      value={client.connection.id}
      onChange={onChange}
      options={clients.map((each) => {
        const need = needOf(each, kind);
        const Icon = need?.icon;
        return {
          key: each.connection.id,
          name: need ? `${each.name} ${need.text}` : each.name,
          text: (
            <>
              <span className="contents max-[759px]:hidden">
                <MachineIcon client={each} />
              </span>
              <span className="truncate">{each.name}</span>
              {Icon && (
                <Icon
                  size={14}
                  strokeWidth={2}
                  className={`shrink-0 ${need.warn ? 'text-warning-text' : 'text-muted-foreground'}`}
                />
              )}
            </>
          ),
        };
      })}
    />
  </div>
);

const Card = ({
  icon: Icon,
  warn,
  title,
  children,
}: {
  icon: LucideIcon;
  warn?: boolean;
  title: string;
  children: ReactNode;
}) => (
  <div className="card flex items-start gap-3 px-3.5 py-4">
    <Icon
      size={18}
      strokeWidth={1.75}
      className={`shrink-0 ${warn ? 'text-warning-text' : 'text-muted-foreground'}`}
    />
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <span className="font-medium">{title}</span>
      {children}
    </div>
  </div>
);

/** In place of the providers of a machine that cannot be asked now. */
function Away({ client }: { client: Client }) {
  const { name, state, local, lastSeen } = client;
  const { busy, failure, install } = useInstall(() => client.reconnect());
  const update = (
    <Button
      small
      className="mt-1.5 self-start"
      disabled={busy}
      onClick={() => void install()}
    >
      {busy && <Spin />}
      {failure ? 'Try again' : 'Update the service'}
    </Button>
  );
  if (tooOld(client))
    return (
      <Card icon={CircleAlert} warn title={`${name} needs a newer service`}>
        {local ? (
          <>
            <span className="text-muted-foreground">
              This version has no provider settings. It can be updated only
              while nothing runs.
            </span>
            {failure ? (
              <div className="mt-2.5 flex border-t pt-3">
                <NotInstalled
                  what="The service was not updated"
                  failure={failure}
                  again={update}
                />
              </div>
            ) : (
              update
            )}
          </>
        ) : (
          <>
            <span className="text-muted-foreground">
              This version has no provider settings. Run this in a terminal on
              this {computer()}:
            </span>
            <div className="mt-1.5 flex items-center rounded-lg bg-code py-1 pl-3 pr-1.5">
              <code className="flex-1">agent-kit update --all</code>
              <CopyButton text="agent-kit update --all" label="Copy" />
            </div>
          </>
        )}
      </Card>
    );
  if (state === 'offline' && !local)
    return (
      <Card icon={WifiOff} title={`${name} is offline`}>
        <span className="text-muted-foreground">
          Its providers appear here when it is back.
          {lastSeen && ` Last seen ${dayAndTime(lastSeen)}.`}
        </span>
      </Card>
    );
  return <ConnectionBanner client={client} />;
}

function List({
  clients,
  client,
  onOpen,
}: {
  clients: Client[];
  client: Client;
  onOpen: (kind: AgentKind, page?: Place['page']) => void;
}) {
  const { busy, check } = useCheck(client);
  const now = useNow(true, 20_000);
  return (
    <>
      <ul className="card" aria-label={`Providers on ${client.name}`}>
        {setsOf(client).map((set) => {
          const { kind, provider, info } = set;
          const { text, warn } = standing(client, set);
          const name = agentName(kind);
          const off = !provider.enabled;
          return (
            <li key={kind} className="border-t px-3.5 py-3 first:border-t-0">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  onClick={() => onOpen(kind)}
                >
                  <span className={off ? 'opacity-[0.55]' : undefined}>
                    <AgentIcon kind={kind} size={20} />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span
                      className={`font-medium ${off ? 'opacity-[0.55]' : ''}`}
                    >
                      {name}
                    </span>
                    <span
                      data-tip={text.replaceAll('`', '')}
                      data-tip-cut
                      className={`truncate text-xs ${warn ? 'text-warning-text' : 'text-muted-foreground'}`}
                    >
                      <WithCode text={text} />
                    </span>
                  </span>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {info?.installed && info.version}
                  </span>
                </button>
                {!off && !info?.signedIn && canSignIn(set) ? (
                  <Button small onClick={() => onOpen(kind, 'signin')}>
                    Sign in
                  </Button>
                ) : (
                  <ProgramButton
                    client={client}
                    set={set}
                    onOpen={() => onOpen(kind)}
                  />
                )}
                <TurnSwitch
                  client={client}
                  kind={kind}
                  on={!off}
                  label={name}
                />
                <IconButton
                  icon={ChevronRight}
                  label={`Open ${name}`}
                  onClick={() => onOpen(kind)}
                />
              </div>
              <JobLine client={client} set={set} />
            </li>
          );
        })}
      </ul>
      <div className="mt-2.5 flex min-h-[30px] items-center gap-2 pl-0.5 text-xs text-muted-foreground">
        {checkedText(client.machine?.checkedAt, now)}
        <IconButton
          icon={RefreshCw}
          label="Check again"
          disabled={busy}
          className={busy ? '[&_svg]:animate-spin' : undefined}
          onClick={check}
        />
        <Updates clients={clients} />
      </div>
    </>
  );
}

export function Providers({
  clients,
  place,
  note,
  onPlace,
  onLeave,
}: {
  clients: Client[];
  place: Place;
  /** What the last sync did. */
  note: ReactNode;
  onPlace: (place: Place) => void;
  /** Something behind the panel was opened. */
  onLeave: () => void;
}) {
  const client = clientOf(clients, place);
  if (!client) return null;
  const id = client.connection.id;
  const set = setsOf(client).find((s) => s.kind === place.kind);
  if (place.kind && place.page === 'signin')
    return (
      <SignInPage
        key={`${id}/${place.kind}`}
        client={client}
        kind={place.kind}
        onClose={() => onPlace({ machine: id, kind: place.kind })}
      />
    );
  if (set && place.page === 'models')
    return <ProviderModels key={id} client={client} set={set} />;
  return (
    <>
      {clients.length > 1 && (
        <Machines
          clients={clients}
          client={client}
          kind={place.kind}
          onChange={(machine) => onPlace({ ...place, machine })}
        />
      )}
      {note}
      {client.state !== 'online' || tooOld(client) ? (
        <Away client={client} />
      ) : set ? (
        <ProviderPage
          // What was typed for one machine never moves to another.
          key={`${id}/${set.kind}`}
          client={client}
          set={set}
          onPage={(page) => onPlace({ ...place, machine: id, page })}
          onLeave={onLeave}
        />
      ) : (
        <List
          key={id}
          clients={clients}
          client={client}
          onOpen={(kind, page) => onPlace({ machine: id, kind, page })}
        />
      )}
    </>
  );
}

export const clientOf = (clients: Client[], { machine }: Place) =>
  clients.find((c) => c.connection.id === machine) ?? clients[0];
