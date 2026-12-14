import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentKind, SignIn } from '@agent-kit/protocol';
import {
  Ban,
  Check,
  CircleAlert,
  CircleX,
  Clock,
  Copy,
  ExternalLink,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';
import { AgentIcon } from './AgentIcon.tsx';
import type { Client } from './client.ts';
import { useAttempt, useNow } from './hooks.ts';
import { setsOf } from './standing.ts';
import { threadsOf } from './TurnSwitch.tsx';
import { Button, Input, Spin, useCopied, WithCode } from './ui.tsx';
import { agentName, capital, count } from './words.ts';

// Signing in to a provider on any machine. Its own program there does it and
// keeps the account. The link and the codes are only in this page.

const POLL_MS = 1_000;
const DEVICE_SETTINGS = 'https://chatgpt.com/#settings/Security';
/** The same by hand, when it does not work from here. */
const COMMANDS: Partial<Record<AgentKind, string>> = {
  claude: 'claude auth login',
  codex: 'codex login',
  antigravity: 'agy login',
};
const PAGES: Partial<Record<AgentKind, string>> = {
  codex: 'ChatGPT',
  antigravity: 'Google',
};

/** In the browser of this computer. */
const openPage = (url: string) => window.open(url, '_blank', 'noreferrer');

function CopyText({ text, children }: { text: string; children: ReactNode }) {
  const { copied, copy } = useCopied(text);
  return (
    <Button kind="second" onClick={copy}>
      {copied ? (
        <Check size={14} strokeWidth={1.75} />
      ) : (
        <Copy size={14} strokeWidth={1.75} />
      )}
      {copied ? 'Copied' : children}
    </Button>
  );
}

const Step = ({
  number,
  title,
  children,
}: {
  number: number;
  title: string;
  children: ReactNode;
}) => (
  <li className="flex gap-2.5">
    <span
      aria-hidden
      className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium"
    >
      {number}
    </span>
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <span className="font-medium leading-[22px]">{title}</span>
      {children}
    </div>
  </li>
);

/** What happened, and what can be done now. */
const Outcome = ({
  icon: Icon,
  tone = 'text-muted-foreground',
  title,
  children,
  buttons,
}: {
  icon: LucideIcon | null;
  tone?: string;
  title: string;
  children: ReactNode;
  buttons: ReactNode;
}) => (
  <div
    role="status"
    className="card mt-5 flex max-w-[480px] items-start gap-3 px-4 py-4"
  >
    {Icon ? (
      <Icon
        size={16}
        strokeWidth={1.75}
        className={`mt-0.5 shrink-0 ${tone}`}
      />
    ) : (
      <span className="mt-0.5 shrink-0">
        <Spin size={16} />
      </span>
    )}
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <span className="font-medium">{title}</span>
      <p className="text-muted-foreground">{children}</p>
      <div className="mt-2.5 flex flex-wrap gap-2">{buttons}</div>
    </div>
  </div>
);

const RED = 'text-destructive-text';
const AMBER = 'text-warning-text';

const isOpen = (open: SignIn | null) =>
  open?.state === 'waiting' || open?.state === 'checking';

/** Starts a sign-in, follows it, and ends it when the page is left. */
function useSignIn(client: Client, kind: AgentKind) {
  const path = `providers/${kind}/signin`;
  const [open, setOpen] = useState<SignIn | null>(null);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const latest = useRef<SignIn | null>(null);
  const there = useRef(true);
  const put = (next: SignIn | null) => {
    latest.current = next;
    setOpen(next);
  };
  const drop = (each: SignIn) =>
    client.call<SignIn>('DELETE', `${path}/${each.id}`);
  const online = client.state === 'online';

  const start = async (replace = false) => {
    setStarting(true);
    setProblem(null);
    put(null);
    try {
      const next = await client.call<SignIn>('POST', path, { replace });
      if (there.current) put(next);
      else if (isOpen(next)) void drop(next).catch(() => {});
    } catch (error) {
      setProblem((error as Error).message);
    }
    setStarting(false);
  };
  const finish = async (code: string) => {
    const { id } = latest.current!;
    put(await client.call<SignIn>('POST', `${path}/${id}`, { code }));
  };
  const cancel = async () => put(await drop(latest.current!));

  const follows = online && isOpen(open);
  const id = open?.id;
  useEffect(() => {
    if (!follows) return;
    let asking = false;
    const timer = setInterval(() => {
      if (asking) return;
      asking = true;
      const before = latest.current;
      client
        .call<SignIn>('GET', `${path}/${id}`)
        .catch((error: { status?: number }): SignIn | null =>
          // The service has forgotten it, for example after a restart.
          error.status === 404
            ? { id: id!, startedAt: 0, state: 'ended', problem: 'cancelled' }
            : null
        )
        .then((next) => {
          asking = false;
          // What was done meanwhile is newer.
          if (next && latest.current === before) put(next);
        });
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [client, path, id, follows]);

  useEffect(() => {
    there.current = true;
    return () => {
      there.current = false;
      const each = latest.current;
      if (isOpen(each))
        void client.call('DELETE', `${path}/${each!.id}`).catch(() => {});
    };
  }, [client, path]);

  return { open, starting, problem, start, finish, cancel };
}

/** The whole page: steps while it goes on, and one card for how it ended. */
export function SignInPage({
  client,
  kind,
  onClose,
}: {
  client: Client;
  kind: AgentKind;
  onClose: () => void;
}) {
  const attempt = useAttempt();
  const { open, starting, problem, start, finish, cancel } = useSignIn(
    client,
    kind
  );
  const [code, setCode] = useState('');
  /** Another code after one that was refused. */
  const [again, setAgain] = useState(false);
  const online = client.state === 'online';
  const set = setsOf(client).find((s) => s.kind === kind);
  const [asks, setAsks] = useState(
    () => Boolean(set?.info?.signedIn) && threadsOf(client, kind).length > 0
  );
  const now = useNow(isOpen(open), 10_000);

  const begin = (replace?: boolean) => {
    setCode('');
    setAgain(false);
    void start(replace);
  };
  const begun = useRef(false);
  useEffect(() => {
    if (asks || begun.current) return;
    begun.current = true;
    begin();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it may
  }, [asks]);

  const name = agentName(kind);
  const where = client.name;
  const site = PAGES[kind] ?? name;
  const command = COMMANDS[kind];
  const close = (
    <Button kind="second" onClick={onClose}>
      Close
    </Button>
  );
  const startAgain = (text: string) => (
    <Button onClick={() => begin()}>{text}</Button>
  );

  const body = () => {
    if (asks) {
      const threads = threadsOf(client, kind).length;
      const many = threads > 1;
      return (
        <Outcome
          icon={CircleAlert}
          tone={AMBER}
          title={`${count(threads, 'thread')} ${many ? 'use' : 'uses'} the old account`}
          buttons={
            <>
              <Button onClick={() => setAsks(false)}>Change account</Button>
              <Button kind="second" onClick={onClose}>
                Cancel
              </Button>
            </>
          }
        >
          {many ? 'They go' : 'It goes'} on with the new account from{' '}
          {many ? 'their' : 'its'} next start. The old sign-in is removed from{' '}
          {where}.
        </Outcome>
      );
    }
    if (!online && (starting || !open || isOpen(open)))
      return (
        <Outcome
          icon={WifiOff}
          title={`${where} does not answer`}
          buttons={
            <>
              <Button disabled>Start again</Button>
              {close}
            </>
          }
        >
          The sign-in stops and nothing changes. Start again when {where} is
          online.
        </Outcome>
      );
    if (problem)
      return (
        <Outcome
          icon={CircleX}
          tone={RED}
          title="The sign-in did not start"
          buttons={
            <>
              {startAgain('Try again')}
              {close}
            </>
          }
        >
          {problem}
        </Outcome>
      );
    if (!open)
      return (
        <p
          role="status"
          className="mt-5 flex items-center gap-2 text-muted-foreground"
        >
          <Spin />
          Asking {name} for the page
        </p>
      );
    if (open.state === 'taken') {
      const minutes = Math.floor((Date.now() - open.startedAt) / 60_000);
      return (
        <Outcome
          icon={CircleAlert}
          tone={AMBER}
          title={`A sign-in is already open on ${where}`}
          buttons={
            <>
              <Button kind="second" onClick={() => begin(true)}>
                Replace it
              </Button>
              {close}
            </>
          }
        >
          It was started from another computer{' '}
          {minutes ? `${count(minutes, 'minute')} ago` : 'just now'}.
        </Outcome>
      );
    }
    if (open.state === 'checking')
      return (
        <Outcome
          icon={null}
          title={`Checking with ${name}`}
          buttons={
            <Button kind="second" onClick={() => void attempt(cancel())}>
              Cancel
            </Button>
          }
        >
          {where} finishes the sign-in. This takes a few seconds.
        </Outcome>
      );
    if (open.state === 'done') {
      const plan = set?.info?.plan;
      return (
        <Outcome
          icon={Check}
          tone=""
          title={`${where} is signed in to ${name}`}
          buttons={<Button onClick={onClose}>Done</Button>}
        >
          {plan && `${capital(plan)} plan. `}
          {set?.provider.waits
            ? 'Threads use it when those that work now have finished.'
            : 'New threads can use it now.'}
        </Outcome>
      );
    }
    if (open.state === 'ended')
      switch (open.problem) {
        case 'code':
          return (
            <Outcome
              icon={CircleX}
              tone={RED}
              title={`${name} did not accept this code`}
              buttons={
                <>
                  {startAgain('Start again')}
                  {close}
                </>
              }
            >
              Nothing changed on {where}. Start again to get a new page and a
              new code.
            </Outcome>
          );
        case 'devices':
          return (
            <Outcome
              icon={CircleX}
              tone={RED}
              title="ChatGPT does not allow device codes"
              buttons={
                <>
                  {startAgain('Try again')}
                  <Button
                    kind="second"
                    onClick={() => openPage(DEVICE_SETTINGS)}
                  >
                    Open the settings
                  </Button>
                </>
              }
            >
              Turn on device code sign-in in the security settings of ChatGPT,
              then try again. Or run <code>codex login</code> on {where}.
            </Outcome>
          );
        case 'old':
          return (
            <Outcome
              icon={Clock}
              title={`The ${kind === 'codex' ? 'code' : 'page'} is too old`}
              buttons={
                <>
                  {startAgain(
                    kind === 'codex' ? 'Get a new code' : 'Get a new page'
                  )}
                  {close}
                </>
              }
            >
              It worked for 15 minutes. Nothing changed on {where}.
            </Outcome>
          );
        case 'cancelled':
          return (
            <Outcome
              icon={Ban}
              title="Sign-in cancelled"
              buttons={
                <>
                  <Button kind="second" onClick={() => begin()}>
                    Sign in again
                  </Button>
                  {close}
                </>
              }
            >
              {set?.info?.signedIn
                ? `${where} keeps its old account.`
                : `Nothing changed on ${where}.`}
            </Outcome>
          );
        default:
          return (
            <Outcome
              icon={CircleX}
              tone={RED}
              title={`${name} did not finish the sign-in`}
              buttons={
                <>
                  {startAgain('Try again')}
                  {close}
                </>
              }
            >
              <WithCode
                text={
                  command
                    ? `Try again, or run \`${command}\` in a terminal on ${where}.`
                    : 'Try again.'
                }
              />
            </Outcome>
          );
      }
    if (open.problem === 'code' && !again)
      return (
        <Outcome
          icon={CircleX}
          tone={RED}
          title={`${name} did not accept this code`}
          buttons={
            <>
              <Button
                onClick={() => {
                  setCode('');
                  setAgain(true);
                }}
              >
                Paste again
              </Button>
              <Button kind="second" onClick={() => begin()}>
                Start again
              </Button>
            </>
          }
        >
          Copy the whole code and paste it again. The page is still open.
        </Outcome>
      );

    const left = Math.max(1, Math.ceil(((open.until ?? now) - now) / 60_000));
    return (
      <div className="mt-5 max-w-[480px]">
        <ol className="flex flex-col gap-5">
          <Step
            number={1}
            title={
              open.code
                ? `Open the page of ${site}`
                : `Sign in on the page of ${site}`
            }
          >
            <div className="flex gap-2">
              <Button onClick={() => openPage(open.url!)}>
                <ExternalLink size={14} strokeWidth={1.75} />
                Open the page
              </Button>
              <CopyText text={open.url!}>Copy link</CopyText>
            </div>
          </Step>
          {open.code ? (
            <Step number={2} title="Type this code there">
              <div className="flex items-center gap-4">
                <code className="select-text text-2xl tracking-wide">
                  {open.code}
                </code>
                <CopyText text={open.code}>Copy</CopyText>
              </div>
              <span className="text-xs text-muted-foreground">
                Works for {count(left, 'more minute')}. Type it only on the page
                that you opened from here.
              </span>
            </Step>
          ) : (
            <Step number={2} title="Paste the code that it shows">
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!code.trim()) return;
                  setAgain(false);
                  void attempt(finish(code));
                }}
              >
                <Input
                  autoFocus
                  aria-label="Code"
                  placeholder="Code"
                  autoComplete="off"
                  spellCheck={false}
                  data-typed={code ? true : undefined}
                  value={code}
                  className="font-mono text-[12.5px]"
                  onChange={(e) => setCode(e.target.value)}
                  onKeyDown={(e) => e.key === 'Escape' && setCode('')}
                />
                <Button type="submit" disabled={!code.trim()}>
                  Finish
                </Button>
              </form>
            </Step>
          )}
        </ol>
        <div className="mt-5 flex items-center gap-2 text-muted-foreground">
          <Spin />
          <span role="status" className="flex-1">
            {open.code
              ? 'Waiting for you. This page notices it by itself.'
              : 'Waiting for the code'}
          </span>
          <Button kind="second" onClick={() => void attempt(cancel())}>
            Cancel
          </Button>
        </div>
        {kind === 'antigravity' && (
          <p className="mt-5 text-xs text-muted-foreground">
            With an API key there is no page to open.{' '}
            <button
              type="button"
              className="text-link"
              onClick={() =>
                void attempt(
                  client.call('PATCH', `providers/${kind}`, { signIn: 'key' })
                ).then((worked) => worked && onClose())
              }
            >
              Use an API key instead
            </button>
          </p>
        )}
      </div>
    );
  };

  return (
    <>
      <div className="flex items-center gap-3 px-0.5">
        <AgentIcon kind={kind} size={24} />
        <div className="flex min-w-0 flex-col">
          <h3 className="truncate text-[15px] font-medium leading-5">
            Sign in to {name} on {where}
          </h3>
          <span className="text-xs text-muted-foreground">
            You sign in here. The sign-in is kept on {where} only.
          </span>
        </div>
      </div>
      {body()}
    </>
  );
}
