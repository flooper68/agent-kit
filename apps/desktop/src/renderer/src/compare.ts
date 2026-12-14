import type {
  AgentKind,
  Provider,
  SharedSettings,
  Variable,
} from '@agent-kit/protocol';
import { agentName } from './words.ts';

// What "Sync all" would replace. The service of each machine follows the same
// rules: paths, sign-ins, keys and the values of sensitive variables stay.

export const SIGN_INS: Record<Provider['signIn'], string> = {
  google: 'Google plan',
  key: 'Gemini API key',
  platform: 'Gemini Enterprise',
};
export const COMPACT_IDLE: Record<Provider['compactIdle'], string> = {
  return: 'When you return',
  never: 'Never',
};

export interface Change {
  kind: AgentKind;
  /** The setting. Null is the provider itself, on or off. */
  what: string | null;
  /** The setting is a variable, and this its name. */
  variable?: boolean;
  before?: string;
  after: string;
  /** `before` and `after` are values as they were typed. */
  code?: boolean;
  /** The machine needs its value typed afterwards. */
  unset?: boolean;
}
/** What one machine gets, and the sensitive variables that stay as they are. */
export interface Difference {
  changes: Change[];
  kept: string[];
}

const onOff = (on: boolean) => (on ? 'On' : 'Off');
const NONE = 'none';

const listed = (ids: string[], { found }: Provider) =>
  ids
    .map((id) => found.find((m) => m.id === id)?.name ?? id)
    .sort()
    .join(', ') || NONE;
const same = (a: string[], b: string[]) =>
  [...a].sort().join('\n') === [...b].sort().join('\n');

function variablesOf(kind: AgentKind, from: Variable[], to: Variable[]) {
  const changes: Change[] = [];
  const kept: string[] = [];
  const add = (what: string, change: Omit<Change, 'kind' | 'what'>) =>
    changes.push({ kind, what, variable: true, ...change });
  for (const { name, value = '', sensitive } of from) {
    const there = to.find((v) => v.name === name);
    if (there?.sensitive) {
      if (!sensitive) kept.push(name);
    } else if (sensitive)
      add(
        name,
        there?.value
          ? { after: 'Hidden, keeps its value there' }
          : { after: 'Added, you type its value there', unset: true }
      );
    else if (there?.value !== value)
      add(name, {
        before: there?.value,
        after: value || '(empty)',
        code: true,
      });
  }
  for (const { name, value, sensitive } of to)
    if (!sensitive && !from.some((v) => v.name === name))
      add(name, { before: value, after: 'Removed' });
  return { changes, kept };
}

/** What changes for one provider when `to` gets the settings of `from`. */
export function compare(
  kind: AgentKind,
  from: Provider,
  to: Provider
): Difference {
  const changes: Change[] = [];
  const add = (
    differs: boolean,
    what: string | null,
    text: (p: Provider) => string,
    code = false
  ) => {
    if (differs)
      changes.push({ kind, what, before: text(to), after: text(from), code });
  };
  const decides = `${agentName(kind)} decides`;
  add(from.enabled !== to.enabled, null, (p) => onOff(p.enabled));
  add(from.usage !== to.usage, 'Show how much is used', (p) => onOff(p.usage));
  add(
    from.compactAfter !== to.compactAfter,
    'Auto-compact after',
    (p) => p.compactAfter?.toLocaleString('en') ?? decides
  );
  add(
    from.compactIdle !== to.compactIdle,
    'Compact idle threads',
    (p) => COMPACT_IDLE[p.compactIdle]
  );
  add(from.args !== to.args, 'Launch arguments', (p) => p.args || NONE, true);
  add(from.signIn !== to.signIn, 'Sign-in method', (p) => SIGN_INS[p.signIn]);
  add(
    from.project !== to.project,
    'GCP project',
    (p) => p.project ?? NONE,
    true
  );
  add(
    from.location !== to.location,
    'GCP location',
    (p) => p.location ?? NONE,
    true
  );
  add(!same(from.hiddenModels, to.hiddenModels), 'Hidden models', (p) =>
    listed(p.hiddenModels, p)
  );
  add(!same(from.ownModels, to.ownModels), 'Added models', (p) =>
    listed(p.ownModels, p)
  );
  const variables = variablesOf(kind, from.variables, to.variables);
  return {
    changes: [...changes, ...variables.changes],
    kept: variables.kept,
  };
}

/** What is sent: nothing that belongs to the machine it comes from. */
export const shared = ({
  path: _path,
  home: _home,
  keySet: _keySet,
  found: _found,
  waits: _waits,
  account: _account,
  program: _program,
  variables,
  ...rest
}: Provider): SharedSettings => ({
  ...rest,
  variables: variables.map(({ name, value, sensitive }) =>
    sensitive ? { name, sensitive } : { name, value }
  ),
});
