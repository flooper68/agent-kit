import { useState } from 'react';
import type {
  AgentInfo,
  AgentKind,
  Machine,
  Provider,
} from '@agent-kit/protocol';
import {
  CircleAlert,
  CircleArrowUp,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';
import type { Client } from './client.ts';
import { useAttempt } from './hooks.ts';
import { providerWords } from './ProviderMark.tsx';
import { agentName, listOf } from './words.ts';

// What the app says about the providers of a machine, and what they need.

/** Its service is too old to be asked about providers. */
export const tooOld = ({ state, older, machine }: Client) =>
  state === 'mismatch'
    ? older !== 'app'
    : state === 'online' && !machine!.providers;

/** One provider on one machine: the owner's settings, and what was found. */
export interface SetUp {
  kind: AgentKind;
  provider: Provider;
  info?: AgentInfo;
}

/** The providers of a machine that can be set up now. */
export const setsOf = ({ state, machine }: Client): SetUp[] =>
  state !== 'online'
    ? []
    : (Object.entries(machine?.providers ?? {}) as [AgentKind, Provider][]).map(
        ([kind, provider]) => ({
          kind,
          provider,
          info: machine!.agents.find((a) => a.kind === kind),
        })
      );

/** Its sign-in can be done from here. A key or Google Cloud needs none. */
export const canSignIn = ({ kind, provider, info }: SetUp) =>
  Boolean(provider.account && info?.installed) &&
  (kind !== 'antigravity' || provider.signIn === 'google');

const numbers = (version: string) =>
  version.split(/[.-]/).map((part) => parseInt(part, 10) || 0);
const isNewer = (version: string, than: string) => {
  const [a, b] = [numbers(version), numbers(than)];
  const at = a.findIndex((n, i) => n !== (b[i] ?? 0));
  return at >= 0 && a[at]! > (b[at] ?? 0);
};
/** The version that the program could have. Null when it is up to date. */
export const updateOf = ({ provider, info }: SetUp) => {
  const newest = provider.program?.newest;
  return newest &&
    info?.installed &&
    info.version &&
    isNewer(newest, info.version)
    ? newest
    : null;
};
/** The service can do it now. Otherwise a person types a command. */
export const canUpdate = (set: SetUp) =>
  Boolean(updateOf(set)) &&
  !set.provider.program?.command &&
  !set.provider.program?.job;

const unset = ({ variables }: Provider) =>
  variables.filter((v) => v.sensitive && !v.set).map((v) => v.name);
const noValue = (names: string[]) =>
  `${listOf(names)} ${names.length > 1 ? 'have' : 'has'} no value`;

/** How one provider is doing, in a few words. */
export function standing(client: Client, { kind, provider, info }: SetUp) {
  const { enabled, signIn, keySet } = provider;
  if (!enabled)
    return {
      text: 'Off. Its threads can be read, not continued.',
      warn: false,
    };
  if (info && !info.installed) return { text: 'Not installed', warn: false };
  if (kind === 'antigravity' && signIn === 'key' && !keySet)
    return { text: 'It has no API key', warn: true };
  if (info && !info.signedIn) return { text: 'Not signed in', warn: true };
  if (info?.problem) return { text: info.problem, warn: true };
  const missing = unset(provider);
  if (missing.length) return { text: noValue(missing), warn: true };
  if (kind === 'antigravity' && info && signIn !== 'google')
    return {
      text: signIn === 'key' ? 'Uses an API key' : 'Uses Gemini Enterprise',
      warn: false,
    };
  return { text: providerWords(client, info), warn: false };
}

/** The one thing a machine needs most. With `kind` only about that provider. */
export function needOf(
  client: Client,
  kind: AgentKind | null
): { icon: LucideIcon; warn: boolean; text: string } | null {
  const { state } = client;
  const amber = (text: string) => ({ icon: CircleAlert, warn: true, text });
  if (tooOld(client)) return amber('needs a newer service');
  if (state === 'mismatch') return amber('needs a newer version of this app');
  if (state === 'refused') return amber('does not accept this app');
  if (state !== 'online')
    return {
      icon: WifiOff,
      warn: false,
      text: state === 'offline' ? 'is offline' : 'is not connected yet',
    };
  const about = setsOf(client).filter(
    (s) => s.provider.enabled && (!kind || s.kind === kind)
  );
  const words = (problem: (set: SetUp) => boolean | undefined) =>
    about.filter(problem).map((s) => agentName(s.kind));
  const signedOut = words(({ info }) => info?.installed && !info.signedIn);
  if (signedOut.length)
    return amber(`needs a sign-in for ${listOf(signedOut)}`);
  const broken = words(({ info }) => info?.installed && Boolean(info.problem));
  if (broken.length) return amber(`has a problem with ${listOf(broken)}`);
  const missing = about.flatMap((s) => unset(s.provider));
  if (missing.length)
    return amber(`needs a value for ${listOf([...new Set(missing)])}`);
  const updates = about.filter(updateOf).map((s) => agentName(s.kind));
  return updates.length
    ? {
        icon: CircleArrowUp,
        warn: false,
        text: `has an update for ${listOf(updates)}`,
      }
    : null;
}

/** Asks the programs again what they have. */
export function useCheck(client: Client) {
  const attempt = useAttempt();
  const [busy, setBusy] = useState(false);
  const check = () => {
    setBusy(true);
    void attempt(client.call<Machine>('GET', 'machine?refresh')).finally(() =>
      setBusy(false)
    );
  };
  return { busy, check };
}
