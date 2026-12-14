import type { AgentKind } from '@agent-kit/protocol';
import { ChevronRight } from 'lucide-react';
import { AgentIcon } from './AgentIcon.tsx';
import type { Client, Reported } from './client.ts';
import { WithCode } from './ui.tsx';
import { agentName, capital } from './words.ts';

// What each machine has of Claude, Codex and Antigravity, as a mark and in words.

const ALL: AgentKind[] = ['claude', 'codex', 'antigravity'];

/** The same three in the same order, also before the machine has answered. */
export const providersOf = (
  client: Client
): { kind: AgentKind; info?: Reported }[] => {
  const known = client.agents;
  return known.length
    ? known.map((info) => ({ kind: info.kind, info }))
    : ALL.map((kind) => ({ kind }));
};

const stateOf = (info: Reported | undefined) =>
  !info
    ? 'unknown'
    : info.off
      ? 'off'
      : !info.problem
        ? 'ready'
        : !info.installed
          ? 'absent'
          : 'problem';

/** `Signed in · Max plan`, `Not installed`, `Off`, `Was signed in`. */
export const providerWords = (client: Client, info: Reported | undefined) => {
  if (!info) return 'Not known yet';
  const { problem, installed, signedIn, plan, off } = info;
  const now = client.state === 'online';
  if (off) return now ? 'Off' : 'Was off';
  const text = !problem
    ? 'signed in'
    : !installed
      ? 'not installed'
      : !signedIn
        ? 'not signed in'
        : null;
  if (!text) return now ? 'Has a problem' : 'Had a problem';
  if (!now) return `Was ${text}`;
  return [capital(text), !problem && plan && `${capital(plan)} plan`]
    .filter(Boolean)
    .join(' · ');
};

/** `Codex: not signed in on studio-mac` */
export const providerLabel = (
  client: Client,
  kind: AgentKind,
  info: Reported | undefined
) => {
  const name = agentName(kind);
  if (!info) return `${name}: not known yet on ${client.name}`;
  const text = info.off
    ? 'off'
    : !info.problem
      ? 'ready'
      : !info.installed
        ? 'not installed'
        : !info.signedIn
          ? 'not signed in'
          : 'has a problem';
  return `${name}: ${text} on ${client.name}${client.state === 'online' ? '' : ' when last seen'}`;
};

/**
 * Its logo. A dot: it needs something. A line through it: off. The shape says it,
 * not only the colour.
 */
export function ProviderMark({
  client,
  kind,
  info,
  size = 15,
}: {
  client: Client;
  kind: AgentKind;
  info: Reported | undefined;
  size?: number;
}) {
  const label = providerLabel(client, kind, info);
  return (
    <span
      role="img"
      aria-label={label}
      data-tip={label}
      className="provider-mark"
      data-state={stateOf(info)}
    >
      <AgentIcon kind={kind} size={size} />
    </span>
  );
}

/** One line for each provider of a machine. It opens its page. */
export const ProviderRows = ({
  client,
  onOpen,
}: {
  client: Client;
  onOpen: (kind: AgentKind) => void;
}) => (
  <ul aria-label={`Providers on ${client.name}`}>
    {providersOf(client).map(({ kind, info }) => {
      const full = client.state === 'online' && !info?.off && info?.problem;
      return (
        <li key={kind}>
          <button
            type="button"
            className="-mx-1.5 flex min-h-[26px] w-[calc(100%+12px)] items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-accent"
            onClick={() => onOpen(kind)}
          >
            <ProviderMark client={client} kind={kind} info={info} />
            <span className="w-[84px] shrink-0">{agentName(kind)}</span>
            <span
              data-tip={full ? full.replaceAll('`', '') : undefined}
              data-tip-cut
              className={`min-w-0 flex-1 truncate ${full && info.installed ? 'text-warning-text' : 'text-muted-foreground'}`}
            >
              <WithCode text={full || providerWords(client, info)} />
            </span>
            <ChevronRight
              size={14}
              strokeWidth={1.75}
              className="shrink-0 text-muted-foreground"
            />
          </button>
        </li>
      );
    })}
  </ul>
);
