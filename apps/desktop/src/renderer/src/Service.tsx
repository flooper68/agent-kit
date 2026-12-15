import type { ReactNode } from 'react';
import type { Running } from '@agent-kit/protocol';
import {
  CircleAlert,
  CircleHelp,
  Download,
  SquareTerminal,
  Unplug,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';
import type { Installed } from '../../shared.ts';
import { Signal, type Client } from './client.ts';
import { useSignal } from './hooks.ts';
import { Banner, Button, CopyButton, Spin } from './ui.tsx';
import { count } from './words.ts';
import { computer } from './computer.ts';

type Failure = Extract<Installed, { ok: false }>;

// There is one service on this computer, so every screen that can install it
// shows the same try. Why it failed stays until the next one.
const changed = new Signal();
let busy = false;
let failure: Failure | null = null;
const set = (now: boolean, why: Failure | null) => {
  [busy, failure] = [now, why];
  changed.bump();
};

/** The service runs, so it does not matter any more what was wrong. */
export const forgetFailure = () => failure && set(busy, null);

/** Installs the service again, which also starts and updates it. */
export function useInstall(onDone: () => void) {
  useSignal(changed);
  const install = async () => {
    set(true, failure);
    const result = await window.desktop.installService();
    set(false, result.ok ? null : result);
    if (result.ok) onDone();
  };
  return { busy, failure, install };
}

/** What a program printed, to read and to copy. */
export const Output = ({ text }: { text: string }) => (
  <div className="w-full overflow-hidden rounded-xl border bg-code">
    <div className="flex h-[34px] items-center pl-3 pr-1.5 text-xs text-muted-foreground">
      <span className="flex-1">Output</span>
      <CopyButton text={text} label="Copy the output" />
    </div>
    <pre className="max-h-40 select-text overflow-y-auto whitespace-pre-wrap px-3 pb-3 font-mono text-xs leading-[18px]">
      {text}
    </pre>
  </div>
);

const WHY: Record<
  Running['why'],
  { text: string; Icon?: LucideIcon; tone?: string }
> = {
  works: { text: 'works' },
  waits: {
    text: 'waits for your answer',
    Icon: CircleHelp,
    tone: 'text-warning-text',
  },
  background: {
    text: 'runs something in the background',
    Icon: SquareTerminal,
  },
};
/** So many threads are named. */
const FEW = 3;

/** Why the service was not installed, and the button to try it again. */
export function NotInstalled({
  what,
  failure: { busy: threads, output },
  again,
  narrow = false,
}: {
  /** `The service was not updated` */
  what: string;
  failure: Failure;
  again?: ReactNode;
  /** Says less beside each thread, so that a small place needs no scrolling. */
  narrow?: boolean;
}) {
  const one = threads?.length === 1;
  return (
    <div
      role="alert"
      className={`flex min-w-0 flex-1 flex-col items-start ${narrow ? 'gap-1.5' : 'gap-2'}`}
    >
      <p className="font-medium">
        {what}.
        {threads &&
          (threads.length
            ? ` ${count(threads.length, 'thread')} still ${one ? 'runs' : 'run'} something.`
            : ' It is not known whether something runs.')}
      </p>
      {!threads && <Output text={output} />}
      {Boolean(threads?.length) && (
        <>
          <ul className="flex max-w-full flex-col gap-1">
            {threads!.slice(0, FEW).map(({ title, why }, i) => {
              const { text, Icon, tone = 'text-muted-foreground' } = WHY[why];
              return (
                <li
                  key={i}
                  className="flex items-center gap-1.5"
                  data-tip={narrow ? `${title} ${text}` : undefined}
                >
                  <span className={`shrink-0 ${tone}`}>
                    {Icon ? (
                      <Icon size={13} strokeWidth={2} />
                    ) : (
                      <Spin size={13} />
                    )}
                  </span>
                  <span className="truncate">{title}</span>
                  <span
                    className={
                      narrow ? 'sr-only' : 'shrink-0 text-muted-foreground'
                    }
                  >
                    · {text}
                  </span>
                </li>
              );
            })}
            {threads!.length > FEW && (
              <li className="pl-[19px] text-muted-foreground">
                and {threads!.length - FEW} more
              </li>
            )}
          </ul>
          {!narrow && (
            <p className="text-muted-foreground">
              Try again when {one ? 'it is' : 'they are'} done.
            </p>
          )}
        </>
      )}
      {narrow ? (
        <div className="mt-1 flex items-center gap-2">
          {again}
          {Boolean(threads?.length) && (
            <span className="text-xs text-muted-foreground">
              when {one ? 'it is' : 'they are'} done
            </span>
          )}
        </div>
      ) : (
        again
      )}
    </div>
  );
}

/** The update of this computer's service, beside the details of the machine. */
export function UpdateService({ client }: { client: Client }) {
  const { busy, failure, install } = useInstall(() => client.reconnect());
  const button = (
    <Button small disabled={busy} onClick={() => void install()}>
      {busy && <Spin />}
      {failure ? 'Try again' : 'Update the service'}
    </Button>
  );
  if (failure)
    return (
      <NotInstalled
        what="The service was not updated"
        failure={failure}
        again={button}
        narrow
      />
    );
  return (
    <div className="flex flex-col items-start gap-2.5">
      <p>
        The service on this {computer()} is older than the app. Update it to
        continue. That is possible only while nothing runs.
      </p>
      {button}
    </div>
  );
}

/** Tells the app to look again which machines it knows. */
export const MACHINES_CHANGED = 'agent-kit-machines';

/** Says why a machine cannot be used now. Nothing while it can. */
export function ConnectionBanner({ client }: { client: Client }) {
  const { busy, failure, install } = useInstall(() => client.reconnect());
  const fix = (label: string) => (
    <Button small disabled={busy} onClick={() => void install()}>
      {busy && <Spin />}
      {label}
    </Button>
  );
  const { state, local, name, older } = client;
  if (state === 'online') return null;
  if (state === 'connecting')
    return (
      <Banner icon={Unplug} tone="quiet">
        Connecting to {local ? 'the service' : name}…
      </Banner>
    );
  if (state === 'mismatch' && older === 'app')
    return (
      <Banner icon={Download} tone="warning">
        This app is older than the service on{' '}
        {local ? `this ${computer()}` : name}. Install the new version of the
        app to continue.
      </Banner>
    );
  const update = state === 'mismatch';
  // What ran has ended when the service has.
  if (local && failure && !(failure.busy && state === 'offline')) {
    const Icon = update ? Download : Unplug;
    const done = update
      ? 'updated'
      : state === 'refused'
        ? 'started again'
        : 'started';
    return (
      <div className="banner items-start px-3 py-[11px]">
        <Icon
          size={16}
          strokeWidth={1.75}
          className="mt-px shrink-0 text-warning-text"
        />
        <NotInstalled
          what={`The service was not ${done}`}
          failure={failure}
          again={fix('Try again')}
        />
      </div>
    );
  }
  if (update)
    return (
      <Banner
        icon={Download}
        tone="warning"
        action={local && fix('Update the service')}
      >
        {local ? (
          <>
            The service on this {computer()} is older than the app. Update it to
            continue. That is possible only while nothing runs.
          </>
        ) : (
          <>
            The service on {name} is older than the app. Run{' '}
            <code>agent-kit update --all</code> in a terminal on this{' '}
            {computer()}.
          </>
        )}
      </Banner>
    );
  if (local)
    return (
      <Banner icon={Unplug} tone="warning" action={fix('Start the service')}>
        {state === 'refused'
          ? `The service on this ${computer()} does not accept this app. Starting it again repairs this.`
          : `The service on this ${computer()} is not running. Agents cannot work until it starts.`}
      </Banner>
    );
  if (state === 'refused')
    return (
      <Banner
        icon={CircleAlert}
        tone="warning"
        action={
          <Button
            small
            kind="second"
            onClick={() =>
              void window.desktop
                .removeMachine(client.connection.id)
                .then(() => window.dispatchEvent(new Event(MACHINES_CHANGED)))
            }
          >
            Remove machine
          </Button>
        }
      >
        {name} does not accept this app any more. To add it again you need a new
        code.
      </Banner>
    );
  return (
    <Banner icon={WifiOff} tone="quiet">
      {name} is offline. Trying again by itself. You can write now and send
      later.
    </Banner>
  );
}
