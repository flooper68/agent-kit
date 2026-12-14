import { useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  AgentKind,
  Provider,
  ProviderChange,
  Variable,
} from '@agent-kit/protocol';
import { DropdownMenu } from '@agent-kit/ui';
import {
  ChevronDown,
  Clock,
  Ellipsis,
  Lock,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import { AgentIcon } from './AgentIcon.tsx';
import { isDefault } from './choices.ts';
import type { Client } from './client.ts';
import { useAttempt, useNow } from './hooks.ts';
import {
  CommandLine,
  failedText,
  InstallCard,
  JobLine,
  useProgram,
  versionText,
} from './Program.tsx';
import {
  canSignIn,
  canUpdate,
  updateOf,
  standing,
  useCheck,
  type SetUp,
} from './standing.ts';
import { providerWords } from './ProviderMark.tsx';
import { COMPACT_IDLE, SIGN_INS } from './compare.ts';
import { threadsOf, TurnSwitch } from './TurnSwitch.tsx';
import {
  Button,
  Dialog,
  Field,
  IconButton,
  Input,
  MenuItem,
  Spin,
  Strip,
  Toggle,
  WithCode,
} from './ui.tsx';
import { agentName, checkedText, count } from './words.ts';
import { keyOf, useWorld } from './world.ts';

const Section = ({
  title,
  about,
  action,
  children,
}: {
  title: string;
  about?: string;
  action?: ReactNode;
  children: ReactNode;
}) => (
  <section aria-label={title} className="mt-5">
    <div className="mb-2 flex min-h-5 items-center gap-2">
      <h3 className="shrink-0 font-medium">{title}</h3>
      <p className="min-w-0 flex-1 text-xs text-muted-foreground">{about}</p>
      {action}
    </div>
    {children}
  </section>
);

/** What a setting is, and beside it how it is changed. */
const Row = ({
  title,
  about,
  warn,
  children,
}: {
  title: ReactNode;
  about?: ReactNode;
  warn?: boolean;
  children?: ReactNode;
}) => (
  <div className="flex min-h-[52px] items-center gap-6 border-t px-3.5 py-[11px] first:border-t-0">
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className={`font-medium ${warn ? 'text-warning-text' : ''}`}>
        {title}
      </span>
      {about && <span className="text-xs text-muted-foreground">{about}</span>}
    </div>
    {children}
  </div>
);

const Problem = ({ children }: { children: string | null }) =>
  children && (
    <p role="alert" className="text-xs text-destructive-text">
      {children}
    </p>
  );

/** A text that is saved when it is left. What was refused stays, with the reason. */
function TextRow({
  title,
  about,
  value,
  placeholder,
  mono = true,
  read = (text) => text,
  onSave,
}: {
  title: string;
  about?: string;
  value: string;
  placeholder?: string;
  mono?: boolean;
  read?: (text: string) => unknown;
  onSave: (value: unknown) => Promise<unknown>;
}) {
  const attempt = useAttempt();
  const [typed, setTyped] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const there = useRef(true);
  const saving = useRef<string | null>(null);
  const latest = useRef(typed);
  latest.current = typed;
  useEffect(() => {
    there.current = true;
    return () => void (there.current = false);
  }, []);

  const drop = () => {
    setTyped(null);
    setProblem(null);
  };
  const save = async () => {
    if (typed === null || problem || saving.current === typed) return;
    if (typed.trim() === value) return drop();
    saving.current = typed;
    const saved = onSave(read(typed.trim()));
    try {
      await saved;
      // The new value comes from the machine a moment later.
      setTimeout(() => setTyped((now) => (now === typed ? null : now)), 300);
    } catch (error) {
      // The field is gone, so it is said elsewhere.
      if (!there.current) void attempt(saved);
      else if (latest.current === typed) setProblem((error as Error).message);
    }
    if (saving.current === typed) saving.current = null;
  };
  return (
    <Row title={title} about={about}>
      <div className="flex w-[264px] shrink-0 flex-col gap-1.5">
        <Input
          aria-label={title}
          aria-invalid={Boolean(problem)}
          data-typed={typed === null ? undefined : true}
          value={typed ?? value}
          placeholder={placeholder}
          spellCheck={false}
          className={mono ? 'font-mono text-[12.5px]' : undefined}
          onChange={(e) => {
            setTyped(e.target.value);
            setProblem(null);
          }}
          onBlur={() => void save()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void save();
            if (e.key === 'Escape') drop();
          }}
        />
        <Problem>{problem}</Problem>
      </div>
    </Row>
  );
}

function ToggleRow({
  title,
  about,
  on,
  onChange,
}: {
  title: string;
  about?: string;
  on: boolean;
  onChange: (on: boolean) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Row title={title} about={about}>
      <Toggle
        on={on}
        label={title}
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void onChange(!on).finally(() => setBusy(false));
        }}
      />
    </Row>
  );
}

function PickRow<T extends string>({
  title,
  about,
  options,
  value,
  onChange,
}: {
  title: string;
  about: string;
  options: Record<T, string>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <Row title={title} about={about}>
      <DropdownMenu>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            aria-label={`${title}: ${options[value]}`}
            className="field w-[264px] shrink-0 justify-between"
          >
            <span className="truncate">{options[value]}</span>
            <ChevronDown
              size={14}
              strokeWidth={1.75}
              className="text-muted-foreground"
            />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end" className="w-[264px]">
          {(Object.keys(options) as T[]).map((key) => (
            <MenuItem
              key={key}
              chosen={key === value}
              onSelect={() => key !== value && onChange(key)}
            >
              {options[key]}
            </MenuItem>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu>
    </Row>
  );
}

/** A secret goes to the service once, and never comes back. */
function SecretField({
  label,
  placeholder,
  onSave,
}: {
  label: string;
  placeholder: string;
  onSave: (value: string) => Promise<unknown>;
}) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!value || busy) return;
        setBusy(true);
        onSave(value)
          .then(
            () => setValue(''),
            (error: Error) => setProblem(error.message)
          )
          .finally(() => setBusy(false));
      }}
    >
      <div className="flex items-center gap-2">
        <Input
          type="password"
          autoComplete="off"
          aria-label={label}
          aria-invalid={Boolean(problem)}
          data-typed={value ? true : undefined}
          value={value}
          placeholder={placeholder}
          className="font-mono text-[12.5px]"
          onChange={(e) => {
            setValue(e.target.value);
            setProblem(null);
          }}
          onKeyDown={(e) => e.key === 'Escape' && setValue('')}
        />
        <Button type="submit" small kind="second" disabled={!value || busy}>
          Save
        </Button>
      </div>
      <Problem>{problem}</Problem>
    </form>
  );
}

// --- variables

/** Adds a variable, or gives a known one another value. */
function VariableDialog({
  client,
  kind,
  variable,
  names,
  onClose,
}: {
  client: Client;
  kind: AgentKind;
  variable?: Variable;
  names: string[];
  onClose: () => void;
}) {
  const [name, setName] = useState(variable?.name ?? '');
  const [value, setValue] = useState(variable?.value ?? '');
  const [sensitive, setSensitive] = useState(Boolean(variable?.sensitive));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const on = `${agentName(kind)} on ${client.name}`;
  const save = async () => {
    if (!variable && names.includes(name.trim()))
      return setProblem(`${name.trim()} is in the list already.`);
    setBusy(true);
    try {
      await client.call('POST', `providers/${kind}/variables`, {
        name: name.trim(),
        value,
        sensitive,
      });
      onClose();
    } catch (error) {
      setProblem((error as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={variable ? `Change ${variable.name}` : `Add a variable for ${on}`}
      about={variable && `For ${on}.`}
      onClose={onClose}
      onSubmit={() => void save()}
      buttons={
        <>
          <Button kind="second" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={busy || !name.trim() || (sensitive && !value)}
          >
            {busy && <Spin />}
            {variable ? 'Save' : 'Add'}
          </Button>
        </>
      }
    >
      {!variable && (
        <Field label="Name">
          <Input
            autoFocus
            value={name}
            spellCheck={false}
            className="font-mono text-[12.5px]"
            onChange={(e) => {
              setName(e.target.value);
              setProblem(null);
            }}
          />
        </Field>
      )}
      <div className="flex items-center gap-4">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium">Sensitive</span>
          <span className="text-xs text-muted-foreground">
            Hidden after you save it, and never copied to another machine.
          </span>
        </div>
        <Toggle
          on={sensitive}
          label="Sensitive"
          onClick={() => setSensitive(!sensitive)}
        />
      </div>
      <Field label="Value" problem={problem}>
        <Input
          autoFocus={Boolean(variable)}
          type={sensitive ? 'password' : 'text'}
          autoComplete="off"
          value={value}
          spellCheck={false}
          placeholder={variable?.sensitive ? 'New value' : undefined}
          className="font-mono text-[12.5px]"
          onChange={(e) => {
            setValue(e.target.value);
            setProblem(null);
          }}
        />
      </Field>
    </Dialog>
  );
}

function Variables({
  client,
  kind,
  variables,
}: {
  client: Client;
  kind: AgentKind;
  variables: Variable[];
}) {
  const attempt = useAttempt();
  const [editing, setEditing] = useState<Variable | 'new' | null>(null);
  const [removing, setRemoving] = useState<Variable | null>(null);
  const path = `providers/${kind}/variables`;
  return (
    <Section
      title="Environment variables"
      action={
        <Button small kind="second" onClick={() => setEditing('new')}>
          <Plus size={14} strokeWidth={1.75} />
          Add
        </Button>
      }
    >
      <ul className="card">
        {!variables.length && (
          <li className="px-3.5 py-3 text-muted-foreground">None.</li>
        )}
        {variables.map((variable) => {
          const { name, value, sensitive, set } = variable;
          return (
            <li
              key={name}
              className="grid min-h-11 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2 border-t py-[7px] pl-3.5 pr-2 first:border-t-0"
            >
              <code className="truncate" data-tip={name} data-tip-cut>
                {name}
              </code>
              {!sensitive ? (
                <code className="truncate" data-tip={value} data-tip-cut>
                  {value}
                </code>
              ) : set ? (
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <Lock size={13} strokeWidth={1.75} />
                  Hidden
                </span>
              ) : (
                <SecretField
                  label={name}
                  placeholder="Value missing here"
                  onSave={(value) =>
                    client.call('POST', path, { name, value, sensitive: true })
                  }
                />
              )}
              <DropdownMenu>
                <DropdownMenu.Trigger asChild>
                  <IconButton icon={Ellipsis} label={`Actions for ${name}`} />
                </DropdownMenu.Trigger>
                <DropdownMenu.Content align="end" className="min-w-[160px]">
                  <MenuItem icon={Pencil} onSelect={() => setEditing(variable)}>
                    Change…
                  </MenuItem>
                  <MenuItem
                    icon={Trash2}
                    danger
                    onSelect={() => setRemoving(variable)}
                  >
                    Remove…
                  </MenuItem>
                </DropdownMenu.Content>
              </DropdownMenu>
            </li>
          );
        })}
      </ul>
      {editing && (
        <VariableDialog
          client={client}
          kind={kind}
          variable={editing === 'new' ? undefined : editing}
          names={variables.map((v) => v.name)}
          onClose={() => setEditing(null)}
        />
      )}
      {removing && (
        <Dialog
          title={`Remove ${removing.name}?`}
          onClose={() => setRemoving(null)}
          buttons={
            <>
              <Button kind="second" autoFocus onClick={() => setRemoving(null)}>
                Cancel
              </Button>
              <Button
                kind="danger"
                onClick={() => {
                  setRemoving(null);
                  void attempt(
                    client.call(
                      'DELETE',
                      `${path}/${encodeURIComponent(removing.name)}`
                    )
                  );
                }}
              >
                Remove
              </Button>
            </>
          }
        >
          <p>
            {agentName(kind)} on {client.name} starts without it.
            {removing.set && ' Its value is deleted and cannot be shown again.'}
          </p>
        </Dialog>
      )}
    </Section>
  );
}

// --- models

const modelsOf = ({ found, hiddenModels, ownModels }: Provider) => {
  const models = found.filter((m) => !isDefault(m.id));
  return {
    models,
    hidden: models.filter((m) => hiddenModels.includes(m.id)).length,
    own: ownModels.filter((id) => !models.some((m) => m.id === id)),
  };
};

const modelsText = (provider: Provider) => {
  const { models, hidden, own } = modelsOf(provider);
  const shown = models.length - hidden + own.length;
  if (!models.length && !own.length) return 'It has not said which it has';
  if (!hidden && !own.length) return `All ${shown} shown`;
  return [
    `${shown} shown`,
    hidden && `${hidden} hidden`,
    own.length && `${own.length} added by you`,
  ]
    .filter(Boolean)
    .join(', ');
};

export function ProviderModels({
  client,
  set: { kind, provider },
}: {
  client: Client;
  set: SetUp;
}) {
  const attempt = useAttempt();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { models, own } = modelsOf(provider);
  const { hiddenModels, ownModels } = provider;
  const name = agentName(kind);
  const patch = (change: ProviderChange) => {
    setBusy(true);
    return client
      .call('PATCH', `providers/${kind}`, change)
      .finally(() => setBusy(false));
  };
  const add = async () => {
    const id = typed.trim();
    if (ownModels.includes(id) || models.some((m) => m.id === id))
      return setProblem(`${id} is in the list already.`);
    try {
      await patch({ ownModels: [...ownModels, id] });
      setTyped('');
    } catch (error) {
      setProblem((error as Error).message);
    }
  };
  return (
    <>
      <p className="mb-3 text-muted-foreground">
        For {name} on {client.name}. Hidden models are not offered for new
        threads. Threads that use one keep it.
      </p>
      <div className="card">
        {!models.length && !own.length && (
          <p className="px-3.5 py-3 text-muted-foreground">
            {name} has not said which models it has.
          </p>
        )}
        {models.map(({ id, name }) => {
          const hidden = hiddenModels.includes(id);
          return (
            <Row
              key={id}
              title={
                hidden ? (
                  <span className="font-normal text-muted-foreground">
                    {name}
                  </span>
                ) : (
                  name
                )
              }
              about={hidden && 'Hidden'}
            >
              <Toggle
                on={!hidden}
                label={`Show ${name}`}
                disabled={busy}
                onClick={() =>
                  void attempt(
                    patch({
                      hiddenModels: hidden
                        ? hiddenModels.filter((m) => m !== id)
                        : [...hiddenModels, id],
                    })
                  )
                }
              />
            </Row>
          );
        })}
        {own.map((id) => (
          <Row
            key={id}
            title={id}
            about={`Added by you. ${name} says if it does not know it.`}
          >
            <IconButton
              icon={Trash2}
              label={`Remove ${id}`}
              disabled={busy}
              onClick={() =>
                void attempt(
                  patch({ ownModels: ownModels.filter((m) => m !== id) })
                )
              }
            />
          </Row>
        ))}
      </div>
      <Section title="Add a model">
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed.trim() && !busy) void add();
          }}
        >
          <div className="flex items-center gap-2">
            <Input
              aria-label="Model id"
              aria-invalid={Boolean(problem)}
              data-typed={typed ? true : undefined}
              placeholder={`Model id, as ${name} writes it`}
              value={typed}
              spellCheck={false}
              className="font-mono text-[12.5px]"
              onChange={(e) => {
                setTyped(e.target.value);
                setProblem(null);
              }}
              onKeyDown={(e) => e.key === 'Escape' && setTyped('')}
            />
            <Button
              type="submit"
              kind="second"
              disabled={!typed.trim() || busy}
            >
              Add
            </Button>
          </div>
          <Problem>{problem}</Problem>
        </form>
      </Section>
    </>
  );
}

// --- the page

const HOMES: Partial<
  Record<AgentKind, [title: string, about: string, usual: string]>
> = {
  claude: [
    'CLAUDE_CONFIG_DIR path',
    'Sign-in, skills and plugins are there.',
    '~/.claude',
  ],
  codex: [
    'CODEX_HOME path',
    'Sign-in, settings and past conversations.',
    '~/.codex',
  ],
};

/** It asks first, because the threads stop with it. */
function SignOut({ client, kind }: { client: Client; kind: AgentKind }) {
  const attempt = useAttempt();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const name = agentName(kind);
  const threads = threadsOf(client, kind);
  const working = threads.filter((t) => t.startedAt !== null).length;
  const signOut = () => {
    setBusy(true);
    void attempt(client.call('DELETE', `providers/${kind}/account`)).finally(
      () => {
        setBusy(false);
        setAsking(false);
      }
    );
  };
  return (
    <>
      <Button small kind="quiet" onClick={() => setAsking(true)}>
        Sign out…
      </Button>
      {asking && (
        <Dialog
          title={`Sign out of ${name} on ${client.name}?`}
          onClose={() => setAsking(false)}
          onSubmit={signOut}
          buttons={
            <>
              <Button
                kind="second"
                disabled={busy}
                onClick={() => setAsking(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                {busy && <Spin />}
                Sign out
              </Button>
            </>
          }
        >
          <p>
            {threads.length
              ? `${count(threads.length, 'thread')} ${threads.length > 1 ? 'use' : 'uses'} this account and can only be read until you sign in again.`
              : 'No thread works with this account.'}{' '}
            Other programs on {client.name} that use {name} are signed out too.
          </p>
          {working > 0 && (
            <p className="text-warning-text">
              {count(working, 'thread')} {working > 1 ? 'work' : 'works'} now
              and may stop with an error.
            </p>
          )}
        </Dialog>
      )}
    </>
  );
}

/** `300,000`, `300 000` and `300.000` are the same. Other texts go as they are. */
const readTokens = (text: string) => {
  if (!text) return null;
  const digits = text.replace(/[\s,.]/g, '');
  return /^\d+$/.test(digits) ? Number(digits) : text;
};

/** Everything about one provider on one machine. Each change is saved at once. */
export function ProviderPage({
  client,
  set,
  onPage,
  onLeave,
}: {
  client: Client;
  set: SetUp;
  onPage: (page: 'models' | 'signin') => void;
  onLeave: () => void;
}) {
  const { kind, provider, info } = set;
  const { open } = useWorld();
  const attempt = useAttempt();
  const { busy, check } = useCheck(client);
  const now = useNow(true, 20_000);
  const name = agentName(kind);
  const change = (body: Record<string, unknown>) =>
    client.call('PATCH', `providers/${kind}`, body);
  const save = (field: keyof ProviderChange) => (value: unknown) =>
    change({ [field]: value });

  const threads = threadsOf(client, kind);
  const working = threads.filter((t) => t.startedAt !== null);
  const { text, warn } = standing(client, set);
  const { enabled, signIn, keySet } = provider;
  const claude = kind === 'claude';
  const google = kind === 'antigravity';
  const home = HOMES[kind];
  const signedOut = info?.installed && !info.signedIn;
  const here = canSignIn(set);
  const program = useProgram(client, kind);
  const { command, failed, job } = provider.program ?? {};
  return (
    <>
      <div className="flex items-center gap-3 px-0.5">
        <AgentIcon kind={kind} size={24} />
        <div className="flex min-w-0 flex-1 flex-col">
          <h3 className="truncate text-[15px] font-medium leading-5">
            {name} on {client.name}
          </h3>
          <span
            className={`text-xs ${warn ? 'text-warning-text' : 'text-muted-foreground'}`}
          >
            <WithCode text={text} />
          </span>
        </div>
        <TurnSwitch
          client={client}
          kind={kind}
          on={enabled}
          label={`${name} on ${client.name}`}
        />
      </div>

      {info && !info.installed && provider.program && enabled && (
        <InstallCard client={client} set={set} />
      )}
      {info && (info.installed || google) && (
        <Section title="Account">
          <div className="card">
            {info.installed && !(google && signIn === 'key') && (
              <Row
                warn={signedOut}
                title={
                  signedOut
                    ? 'Not signed in'
                    : providerWords(client, {
                        ...info,
                        off: false,
                        problem: null,
                      })
                }
                about={
                  signedOut
                    ? here
                      ? 'You sign in from here.'
                      : enabled &&
                        info.problem && <WithCode text={info.problem} />
                    : threads.length
                      ? `${count(threads.length, 'thread')} ${threads.length > 1 ? 'use' : 'uses'} this account.`
                      : 'No thread works with it.'
                }
              >
                {here && (
                  <div className="flex shrink-0 gap-2">
                    <Button
                      small
                      kind={signedOut ? undefined : 'second'}
                      onClick={() => onPage('signin')}
                    >
                      {signedOut ? 'Sign in' : 'Change account…'}
                    </Button>
                    {!signedOut && <SignOut client={client} kind={kind} />}
                  </div>
                )}
              </Row>
            )}
            {google && (
              <PickRow
                title="Sign-in method"
                about={
                  {
                    google: 'Uses your Google plan.',
                    key: 'Google charges the key for each use.',
                    platform: `Uses the Google Cloud sign-in of ${client.name}.`,
                  }[signIn]
                }
                options={SIGN_INS}
                value={signIn}
                onChange={(value) => void attempt(change({ signIn: value }))}
              />
            )}
            {google && signIn === 'key' && (
              <Row
                title="API key"
                about={`Kept in the service of ${client.name} only.`}
              >
                {keySet ? (
                  <div className="flex w-[264px] shrink-0 items-center gap-2">
                    <span
                      className="field tracking-[0.2em]"
                      aria-label="The key is set"
                      role="img"
                    >
                      ••••••••••••
                    </span>
                    <Button
                      kind="second"
                      onClick={() =>
                        void attempt(
                          client.call('DELETE', `providers/${kind}/key`)
                        )
                      }
                    >
                      Remove
                    </Button>
                  </div>
                ) : (
                  <div className="w-[264px] shrink-0">
                    <SecretField
                      label="API key"
                      placeholder="Paste the key"
                      onSave={(value) =>
                        client.call('POST', `providers/${kind}/key`, { value })
                      }
                    />
                  </div>
                )}
              </Row>
            )}
            {google && signIn === 'platform' && (
              <>
                <TextRow
                  title="GCP project"
                  value={provider.project ?? ''}
                  onSave={save('project')}
                />
                <TextRow
                  title="GCP location"
                  value={provider.location ?? ''}
                  onSave={save('location')}
                />
              </>
            )}
          </div>
        </Section>
      )}

      <Section title="Program">
        <div className="card">
          <Row
            title={
              !info
                ? 'Not known yet'
                : info.installed
                  ? (info.version ?? 'Installed')
                  : 'Not installed'
            }
            about={
              info && !info.installed && enabled && info.problem ? (
                <WithCode text={info.problem} />
              ) : failed && !job ? (
                `${failedText(client, set)}.`
              ) : (
                versionText(
                  client,
                  set,
                  checkedText(client.machine?.checkedAt, now)
                )
              )
            }
          >
            <div className="flex shrink-0 gap-2">
              {canUpdate(set) && (
                <Button small disabled={program.busy} onClick={program.run}>
                  {failed ? 'Try again' : 'Update'}
                </Button>
              )}
              <Button small kind="second" disabled={busy} onClick={check}>
                {busy && <Spin />}
                Check again
              </Button>
            </div>
          </Row>
          {info?.installed && job && (
            <div className="px-3.5 pb-3">
              <JobLine client={client} set={set} />
            </div>
          )}
          {command && updateOf(set) && (
            <CommandLine client={client} command={command} />
          )}
          <TextRow
            title="Binary path"
            about="Empty: the service finds it."
            value={provider.path ?? ''}
            onSave={save('path')}
          />
          {home && (
            <TextRow
              title={home[0]}
              about={home[1]}
              placeholder={home[2]}
              value={provider.home ?? ''}
              onSave={save('home')}
            />
          )}
        </div>
      </Section>

      <Section
        title="Settings"
        about={
          kind === 'codex'
            ? undefined
            : 'New threads use a change at once, running ones from their next start.'
        }
      >
        {kind === 'codex' && (
          <Strip
            icon={Clock}
            action={
              provider.waits &&
              working[0] && (
                <button
                  type="button"
                  className="text-info-text hover:underline"
                  onClick={() => {
                    onLeave();
                    open(keyOf(client, working[0]!));
                  }}
                >
                  Show {working.length > 1 ? 'one' : 'it'}
                </button>
              )
            }
          >
            All Codex threads of a machine share one program.{' '}
            {provider.waits
              ? `Your last change waits until ${working.length > 1 ? `${working.length} threads finish` : '1 thread finishes'}.`
              : 'A change waits until none of them works.'}
          </Strip>
        )}
        <div className="card">
          <ToggleRow
            title="Show how much is used"
            about="Lets the service ask the plan for its limits."
            on={provider.usage}
            onChange={(usage) => attempt(change({ usage }))}
          />
          {claude && (
            <>
              <TextRow
                title="Auto-compact after"
                about="100,000 to 1,000,000 tokens. Empty: Claude decides."
                placeholder="Claude decides"
                mono={false}
                value={provider.compactAfter?.toLocaleString('en') ?? ''}
                read={readTokens}
                onSave={save('compactAfter')}
              />
              <PickRow
                title="Compact idle threads"
                about="Only threads over 200,000 tokens."
                options={COMPACT_IDLE}
                value={provider.compactIdle}
                onChange={(value) =>
                  void attempt(change({ compactIdle: value }))
                }
              />
            </>
          )}
          {!google && (
            <TextRow
              title="Launch arguments"
              about={kind === 'codex' ? 'Read when Codex starts.' : undefined}
              placeholder="None"
              value={provider.args}
              onSave={save('args')}
            />
          )}
          <Row title="Models" about={modelsText(provider)}>
            <Button small kind="second" onClick={() => onPage('models')}>
              Choose…
            </Button>
          </Row>
        </div>
      </Section>

      <Variables client={client} kind={kind} variables={provider.variables} />
    </>
  );
}
