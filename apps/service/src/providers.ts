import {
  accessSync,
  constants,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import type {
  AgentInfo,
  AgentKind,
  Provider,
  ProviderChange,
  ProviderSettings,
  SharedSettings,
  Variable,
} from '@agent-kit/protocol';
import type { Setup } from './adapters/types.ts';
import { readArgs } from './args.ts';
import { UserError } from './common.ts';
import type { Db } from './db.ts';
import { secretsFile } from './system.ts';

const DEFAULTS: ProviderSettings = {
  enabled: true,
  usage: true,
  args: '',
  variables: [],
  hiddenModels: [],
  ownModels: [],
  path: null,
  home: null,
  compactAfter: null,
  compactIdle: 'never',
  signIn: 'google',
  project: null,
  location: null,
};

type Field = keyof ProviderChange;
const COMMON: Field[] = [
  'enabled',
  'usage',
  'hiddenModels',
  'ownModels',
  'path',
];
const CLAUDE: Field[] = ['args', 'home', 'compactAfter', 'compactIdle'];
const GOOGLE: Field[] = ['signIn', 'project', 'location'];
const FIELDS: Record<AgentKind, Field[]> = {
  claude: [...COMMON, ...CLAUDE],
  codex: [...COMMON, 'args', 'home'],
  antigravity: [...COMMON, ...GOOGLE],
  fake: [...COMMON, ...CLAUDE, ...GOOGLE],
};
/** These stay on their machine when settings are copied to it. */
const OWN: Field[] = ['path', 'home'];
/** What the running program does not need to know. */
const QUIET: Field[] = ['enabled', 'hiddenModels', 'ownModels', 'compactIdle'];

/** The values nobody gets to see again. In a file of their own, by agent. */
interface Secrets {
  key?: string;
  variables?: Record<string, string>;
}

/** Shorter ones would hide ordinary words. */
const MIN_HIDDEN = 6;

interface Deps {
  db: Db;
  home: string;
  machine: string;
  kinds: AgentKind[];
  log: (line: string) => void;
  /** `restart`: an agent's program has to start again to know of it. */
  onChange: (
    kind: AgentKind,
    change: { restart: boolean; turnedOn: boolean }
  ) => void;
}

export type Providers = ReturnType<typeof createProviders>;

/** The owner's settings for the agents of this machine. */
export function createProviders(deps: Deps) {
  const { db } = deps;
  const file = secretsFile(deps.home);

  /** A broken file must not stop the service: it begins without settings. */
  const read = <T>(what: string, from: () => string | null): Partial<T> => {
    try {
      const value: unknown = JSON.parse(from() ?? '{}');
      return typeof value === 'object' && value ? (value as Partial<T>) : {};
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        deps.log(`the ${what} of the providers could not be read`);
      return {};
    }
  };
  const stored = read<Record<AgentKind, Partial<ProviderSettings>>>(
    'settings',
    () => db.getMeta('providers')
  );
  let secrets = read<Record<AgentKind, Secrets>>('secrets', () =>
    readFileSync(file, 'utf8')
  );
  let all = new Map(
    deps.kinds.map((kind) => [kind, { ...DEFAULTS, ...stored[kind] }])
  );

  /** Also values that were replaced: a running program may still know them. */
  const hidden = new Set<string>();
  const noteHidden = () => {
    for (const each of Object.values(secrets))
      for (const value of [each?.key, ...Object.values(each?.variables ?? {})])
        if (value && value.length >= MIN_HIDDEN) hidden.add(value);
  };
  noteHidden();

  const get = (kind: string) => {
    const settings = all.get(kind as AgentKind);
    if (!settings)
      throw new UserError(`${kind} is not available on ${deps.machine}.`, 404);
    return settings;
  };

  /** Everything or nothing. The secrets go first: without them no setting changes. */
  const save = (
    next: Map<AgentKind, ProviderSettings>,
    nextSecrets: typeof secrets
  ) => {
    if (JSON.stringify(nextSecrets) !== JSON.stringify(secrets)) {
      writeFileSync(`${file}.new`, JSON.stringify(nextSecrets), {
        mode: 0o600,
      });
      renameSync(`${file}.new`, file);
    }
    db.setMeta('providers', JSON.stringify(Object.fromEntries(next)));
    const before = all;
    const secretsBefore = secrets;
    all = next;
    secrets = nextSecrets;
    noteHidden();
    for (const [kind, now] of next) {
      const old = before.get(kind)!;
      const loud = (s: ProviderSettings, secret?: Secrets) =>
        JSON.stringify([
          Object.entries(s).filter(([f]) => !QUIET.includes(f as Field)),
          secret,
        ]);
      const restart =
        loud(old, secretsBefore[kind]) !== loud(now, secrets[kind]);
      if (restart || JSON.stringify(old) !== JSON.stringify(now))
        deps.onChange(kind, { restart, turnedOn: now.enabled && !old.enabled });
    }
  };
  const saveOne = (
    kind: AgentKind,
    change: Partial<ProviderSettings>,
    secret: Secrets | undefined = secrets[kind]
  ) =>
    save(new Map(all).set(kind, { ...get(kind), ...change }), {
      ...secrets,
      [kind]: secret,
    });

  // --- what is allowed

  const inHome = (path: string) => path.replace(/^~(?=\/|$)/, homedir());
  const text = (value: unknown, what: string, pattern: RegExp) => {
    if (typeof value !== 'string' || !pattern.test(value))
      throw new UserError(`${what} is not valid.`);
    return value;
  };
  const optional = (check: (value: string) => string) => (value: unknown) =>
    value === null || value === ''
      ? null
      : check(text(value, 'The value', /^[^\0\n]{1,4000}$/).trim());
  const flag = (value: unknown) => {
    if (typeof value !== 'boolean')
      throw new UserError('This can only be on or off.');
    return value;
  };
  const one =
    <T extends string>(...options: T[]) =>
    (value: unknown): T => {
      if (!options.includes(value as T))
        throw new UserError(`This can only be ${options.join(' or ')}.`);
      return value as T;
    };
  const models = (value: unknown) => {
    if (!Array.isArray(value) || value.length > 200)
      throw new UserError('The models are not valid.');
    return [
      ...new Set(value.map((id) => text(id, 'The model', /^[^\s\0]{1,200}$/))),
    ];
  };
  const google = (what: string) =>
    optional((value) => text(value, what, /^[a-z0-9][a-z0-9.:_-]{0,99}$/i));

  const checks = (
    kind: AgentKind
  ): { [F in Field]: (value: unknown) => ProviderSettings[F] } => ({
    enabled: flag,
    usage: flag,
    hiddenModels: models,
    ownModels: models,
    args: (value) => {
      const args = text(value, 'The text', /^[^\0\n]{0,4000}$/).trim();
      readArgs(kind, args);
      return args;
    },
    path: optional((value) => {
      const path = inHome(value);
      try {
        if (!isAbsolute(path) || !statSync(path).isFile()) throw new Error();
        accessSync(path, constants.X_OK);
      } catch {
        throw new UserError(
          `There is no program at ${path} on ${deps.machine}. Write the whole path.`
        );
      }
      return path;
    }),
    home: optional((value) => {
      const path = inHome(value);
      if (
        !isAbsolute(path) ||
        !statSync(path, { throwIfNoEntry: false })?.isDirectory()
      )
        throw new UserError(
          `There is no folder ${path} on ${deps.machine}. Write the whole path.`
        );
      return path;
    }),
    compactAfter: (value) => {
      if (value === null) return null;
      if (
        !Number.isInteger(value) ||
        (value as number) < 100_000 ||
        (value as number) > 1_000_000
      )
        throw new UserError(
          'This must be a whole number from 100,000 to 1,000,000.'
        );
      return value as number;
    },
    compactIdle: one('never', 'return'),
    signIn: one('google', 'key', 'platform'),
    project: google('The project'),
    location: google('The location'),
  });

  const checked = (
    kind: AgentKind,
    change: Record<string, unknown>,
    fields: Field[]
  ) => {
    const check = checks(kind);
    return Object.fromEntries(
      fields
        .filter((field) => change[field] !== undefined)
        .map((field) => [field, check[field](change[field])])
    ) as ProviderChange;
  };

  const variableName = (value: unknown) => {
    const name = text(
      value,
      'The name of the variable',
      /^[A-Za-z_][A-Za-z0-9_]{0,199}$/
    );
    if (/^AGENT_KIT_/.test(name))
      throw new UserError('Names with AGENT_KIT_ belong to Agent Kit.');
    if (name === 'CLAUDE_CONFIG_DIR' || name === 'CODEX_HOME')
      throw new UserError(`${name} has its own field.`);
    return name;
  };
  const variableValue = (value: unknown) => {
    if (typeof value !== 'string' || value.includes('\0'))
      throw new UserError('The value is not valid.');
    if (value.length > 30_000) throw new UserError('The value is too long.');
    return value;
  };
  const without = (kind: AgentKind, name: string) => {
    const { [name]: value, ...rest } = secrets[kind]?.variables ?? {};
    return { value, rest };
  };

  /** The settings of another machine in place of the ones here. */
  const merge = (kind: AgentKind, input: Partial<SharedSettings>) => {
    const now = get(kind);
    const change = checked(
      kind,
      input,
      FIELDS[kind].filter((f) => !OWN.includes(f))
    );
    const values = { ...secrets[kind]?.variables };
    let { variables } = now;
    if (input.variables !== undefined) {
      if (!Array.isArray(input.variables))
        throw new UserError('The variables are not valid.');
      // A sensitive value cannot be brought back, so the ones here all stay.
      const kept = now.variables.filter((v) => v.sensitive);
      const names = new Set(kept.map((v) => v.name));
      const added = input.variables.flatMap((given): Variable[] => {
        const name = variableName(given?.name);
        if (names.has(name)) return [];
        names.add(name);
        if (!given.sensitive)
          return [{ name, value: variableValue(given.value) }];
        const here = now.variables.find((v) => v.name === name)?.value;
        if (here) values[name] = here;
        return [{ name, sensitive: true }];
      });
      variables = [...kept, ...added];
    }
    return {
      settings: { ...now, ...change, variables },
      secrets: { ...secrets[kind], variables: values },
    };
  };

  return {
    isOff: (kind: AgentKind) => all.get(kind)?.enabled === false,
    offText: (name: string) =>
      `${name} is turned off on ${deps.machine}. Turn it on in Settings, Providers.`,
    compactsOnReturn: (kind: AgentKind) =>
      all.get(kind)?.compactIdle === 'return',

    change(kind: string, change: Record<string, unknown>) {
      get(kind);
      const fields = FIELDS[kind as AgentKind];
      const strange = Object.keys(change).find(
        (key) => !fields.includes(key as Field)
      );
      if (strange) throw new UserError(`There is no setting ${strange} here.`);
      saveOne(kind as AgentKind, checked(kind as AgentKind, change, fields));
    },
    /** Takes over the settings of one or more providers, or changes nothing. */
    replace(input: Record<string, unknown>) {
      const next = new Map(all);
      const nextSecrets = { ...secrets };
      for (const [kind, settings] of Object.entries(input)) {
        get(kind);
        if (typeof settings !== 'object' || !settings)
          throw new UserError('The settings are not valid.');
        const merged = merge(kind as AgentKind, settings);
        next.set(kind as AgentKind, merged.settings);
        nextSecrets[kind as AgentKind] = merged.secrets;
      }
      save(next, nextSecrets);
    },

    setVariable(kind: AgentKind, input: Partial<Variable>) {
      const name = variableName(input.name);
      const value = variableValue(input.value);
      if (input.sensitive && !value)
        throw new UserError('A sensitive variable needs a value.');
      const { rest } = without(kind, name);
      const variable: Variable = input.sensitive
        ? { name, sensitive: true }
        : { name, value };
      const { variables } = get(kind);
      saveOne(
        kind,
        {
          variables: variables.some((v) => v.name === name)
            ? variables.map((v) => (v.name === name ? variable : v))
            : [...variables, variable],
        },
        {
          ...secrets[kind],
          variables: input.sensitive ? { ...rest, [name]: value } : rest,
        }
      );
    },
    removeVariable(kind: AgentKind, name: string) {
      const { variables } = get(kind);
      saveOne(
        kind,
        { variables: variables.filter((v) => v.name !== name) },
        { ...secrets[kind], variables: without(kind, name).rest }
      );
    },
    setKey(kind: AgentKind, value: unknown) {
      get(kind);
      if (!FIELDS[kind].includes('signIn'))
        throw new UserError('An API key cannot be set here.');
      const { key: _, ...rest } = secrets[kind] ?? {};
      if (value === null) return saveOne(kind, {}, rest);
      const key = typeof value === 'string' ? value.trim() : '';
      if (!/^[\x21-\x7e]{8,500}$/.test(key))
        throw new UserError('This is not an API key.');
      saveOne(kind, {}, { ...rest, key });
    },

    /** How the agent's program is started now. */
    setup(kind: AgentKind): Setup {
      const settings = all.get(kind) ?? DEFAULTS;
      const values = secrets[kind]?.variables ?? {};
      return {
        path: settings.path,
        home: settings.home,
        args: readSafely(kind, settings.args),
        env: Object.fromEntries(
          settings.variables.flatMap((v) => {
            const value = v.sensitive ? values[v.name] : v.value;
            return value === undefined ? [] : [[v.name, value]];
          })
        ),
        usage: settings.usage,
        compactAfter: settings.compactAfter,
        signIn: settings.signIn,
        key: secrets[kind]?.key ?? null,
        project: settings.project,
        location: settings.location,
      };
    },

    /** For the app: everything but the values of secrets. */
    shown(
      kind: AgentKind,
      found: AgentInfo['models'],
      waits: boolean
    ): Provider {
      const settings = all.get(kind) ?? DEFAULTS;
      const values = secrets[kind]?.variables ?? {};
      return {
        ...settings,
        variables: settings.variables.map((v) =>
          v.sensitive
            ? { name: v.name, sensitive: true, set: v.name in values }
            : { name: v.name, value: v.value }
        ),
        keySet: Boolean(secrets[kind]?.key),
        found,
        waits,
      };
    },
    /** With the models that the owner added, and those that they hide. */
    withOwn(info: AgentInfo): AgentInfo {
      const own = (all.get(info.kind) ?? DEFAULTS).ownModels
        .filter((id) => !info.models.some((m) => m.id === id))
        .map((id) => ({ id, name: id, efforts: [] }));
      return { ...info, models: [...info.models, ...own] };
    },
    /** The agent as everybody else sees it: with the owner's choice of models. */
    seen(info: AgentInfo): AgentInfo {
      const settings = all.get(info.kind) ?? DEFAULTS;
      const { hiddenModels, usage, enabled } = settings;
      const { models } = this.withOwn(info);
      return {
        ...info,
        windows: usage ? info.windows : [],
        models: models.filter((m) => !hiddenModels.includes(m.id)),
        ...(enabled ? {} : { off: true, problem: this.offText(info.name) }),
      };
    },

    /**
     * How much of a text that is still being written can be shown: its end may
     * be the beginning of a secret.
     */
    sure(text: string) {
      let end = text.length;
      for (const secret of hidden)
        for (let n = Math.min(secret.length - 1, text.length); n > 0; n--)
          if (text.endsWith(secret.slice(0, n))) {
            end = Math.min(end, text.length - n);
            break;
          }
      // Not in the middle of a whole one, or `hide` would not find it.
      for (let moved = true; moved; ) {
        moved = false;
        for (const secret of hidden) {
          const at = text.indexOf(secret, Math.max(0, end - secret.length + 1));
          if (at === -1 || at >= end) continue;
          end = at;
          moved = true;
        }
      }
      return end;
    },
    /** Registers an external secret value (e.g. from elastic-secrets.json) for redaction. */
    registerHidden(value: string) {
      if (value && value.length >= MIN_HIDDEN) hidden.add(value);
    },
    /** The same text or data without any value of a secret. */
    hide<T>(value: T): T {
      if (!hidden.size) return value;
      const longestFirst = [...hidden].sort((a, b) => b.length - a.length);
      const clean = (each: unknown): unknown => {
        if (typeof each === 'string') {
          let out = each;
          for (const secret of longestFirst)
            out = out.replaceAll(secret, '•••');
          return out;
        }
        if (Array.isArray(each)) return each.map(clean);
        if (typeof each === 'object' && each)
          return Object.fromEntries(
            Object.entries(each).map(([key, v]) => [key, clean(v)])
          );
        return each;
      };
      return clean(value) as T;
    },
  };
}

/** Arguments from an older version may no longer be allowed. */
const readSafely = (kind: AgentKind, args: string) => {
  try {
    return readArgs(kind, args);
  } catch {
    return [];
  }
};
