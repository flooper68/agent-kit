import { Implementation, ReviewProgress } from './ReviewFlow';
import { go } from './navigation';
import { Choice } from './Choice';
import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Markdown, remarkGfm } from '@agent-kit/ui/console';
import {
  ArrowUp,
  ArrowUpRight,
  Archive,
  Bot,
  Check,
  ChevronDown,
  Columns2,
  Cloud,
  KeyRound,
  Copy,
  CornerDownRight,
  Ellipsis,
  GitBranch,
  Inbox as InboxIcon,
  Laptop,
  Plus,
  PanelRight,
  Route,
  Square,
  X,
} from 'lucide-react';
import {
  keyFor,
  post,
  status,
  supports,
  type Inbox,
  type PaneSpec,
  type Thread,
  type Transcript,
} from './model';

const modelTitle = (model: string) =>
  model === 'claude-opus-5-5'
    ? 'Opus 5.5'
    : model === 'claude-sonnet-5'
      ? 'Sonnet 5'
      : model;
interface Props {
  inbox?: Inbox;
  spec: PaneSpec;
  selected: boolean;
  multi: boolean;
  mobile: boolean;
  leading: ReactNode;
  layoutActions: ReactNode;
  other?: string;
  sent: (id: string, forward: boolean) => void;
  close: () => void;
  focus: () => void;
  split: () => void;
  choose: (id: string) => void;
  beside: (id: string) => void;
  child: () => void;
  refresh: () => void;
}
function Pick({
  label,
  icon,
  text,
  children,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  icon: ReactNode;
  text: string;
  children: ReactNode;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <label title={label + ' · ' + text} className="ak-picker pick">
      {icon}
      <Choice
        display={text}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
      >
        {children}
      </Choice>
    </label>
  );
}
const MessageBody = memo(function MessageBody({ text }: { text: string }) {
  return (
    <div className="ak-markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ href, children }) => (
            <a target="_blank" rel="noopener noreferrer" href={href}>
              {children}
            </a>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
});
function Messages({
  thread: t,
  log,
  inbox,
  act,
  choose,
}: {
  thread: Thread;
  log: Transcript;
  inbox: Inbox;
  act: (key: string, messageId?: string) => void;
  choose: Props['choose'];
}) {
  const scroller = useRef<HTMLDivElement>(null),
    pinned = useRef(true);
  const live = log.turns.find((v) => v.state === 'claimed');
  const cloud = inbox.profiles.find(
    (p) => p.id === t.environment_id && p.review
  );
  const [copied, copy] = useState('');
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [log]);
  return (
    <div
      className="ak-log"
      role="log"
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 70;
      }}
    >
      <div className="messages">
        {!log.messages.length && (
          <div className="thread-empty">
            <Bot />
            <h2>What should {t.role.toLowerCase()} work on?</h2>
          </div>
        )}
        {log.messages.map((m) => {
          const turn = log.turns.find((j) => j.message === m.id);
          const from = inbox.threads.find((v) => v.id === m.sender_id);
          const mine = m.actor === 'Owner' && !from;
          return (
            <article key={m.id} className={mine ? 'outgoing' : 'incoming'}>
              {!mine && (
                <div className="author">
                  <Bot />
                  {m.actor}
                  {from && (
                    <button onClick={() => choose(from.id)}>
                      via {from.title} ↗
                    </button>
                  )}
                </div>
              )}
              {mine ? (
                <div className="bubble">{m.body}</div>
              ) : (
                <MessageBody text={m.body} />
              )}
              <div className="stamp">
                <time title={new Date(m.created_at).toLocaleString()}>
                  {new Date(m.created_at).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </time>
                {turn?.state === 'failed' ? (
                  <a href={'/activity?message=' + m.id}>
                    {turn.failure || 'Failed'} · View trace
                  </a>
                ) : !m.received_at ? (
                  <span>
                    {turn?.state === 'claimed'
                      ? 'Running'
                      : cloud || t.target === 'Chat'
                        ? 'Not started'
                        : 'Queued'}
                  </span>
                ) : mine ? (
                  <span>
                    {turn?.state === 'completed' ? 'Completed' : 'Acknowledged'}
                  </span>
                ) : null}
                {!m.received_at &&
                  t.harness === 'Manual' &&
                  t.target === 'Owner inbox' &&
                  t.state !== 'archived' && (
                    <button onClick={() => act('ack', m.id)}>
                      Acknowledge
                    </button>
                  )}
                <button
                  title="Copy message"
                  aria-label="Copy message"
                  className="copy"
                  onClick={() =>
                    navigator.clipboard.writeText(m.body).then(() => {
                      copy(m.id);
                      setTimeout(() => copy(''), 1500);
                    })
                  }
                >
                  {copied === m.id ? <Check /> : <Copy />}
                </button>
              </div>
              {(cloud || t.target === 'Chat') &&
                !turn &&
                !m.received_at &&
                t.state === 'active' && (
                  <div className="review-approval">
                    <span>
                      {m.cloud_error ||
                        'This message was saved without starting Claude.'}
                    </span>
                    {mine && !cloud?.revoked && (
                      <div>
                        <a
                          href={
                            m.cloud_error?.includes('GitHub')
                              ? '/credentials?environment=' + t.environment_id
                              : '/providers'
                          }
                        >
                          Check credentials
                        </a>{' '}
                        <button
                          disabled={!!live}
                          onClick={() => act('retry-cloud', m.id)}
                        >
                          Retry message
                        </button>
                      </div>
                    )}
                  </div>
                )}
              {log.setups
                ?.filter((run) => run.message === m.id)
                .map((run, i) => {
                  const profile = inbox.profiles.find(
                    (v) => v.id === run.environment
                  );
                  const w = run.receipt?.workspace;
                  return (
                    <section className="review-approval setup-receipt" key={i}>
                      <strong>
                        <Cloud /> {run.name}
                        {profile ? ' · v' + profile.revision : ''}
                      </strong>
                      {run.failure ? (
                        <span>{run.failure}</span>
                      ) : w ? (
                        <>
                          <span>
                            Checkout verified · {profile?.review?.repository} ·{' '}
                            <code title={w.sha}>{w.sha.slice(0, 12)}</code>
                          </span>
                          <span>
                            Node {w.node} · pnpm {w.pnpm}
                            {w.bun ? ' · Bun ' + w.bun : ''}
                            {w.ffmpeg ? ' · FFmpeg ' + w.ffmpeg : ''}
                          </span>
                          {profile?.review?.packages?.length ? (
                            <span>
                              Installed · {profile.review.packages.join(', ')}
                            </span>
                          ) : null}
                          {w.setup && <span>Setup script passed</span>}

                          {profile &&
                          !profile.revoked &&
                          profile.review?.ref.toLowerCase() !== w.sha ? (
                            <span>
                              This revision follows a branch or tag. Ask Chat to
                              pin the verified commit.
                            </span>
                          ) : profile && !profile.revoked ? (
                            <a href={'/app?cloud=' + profile.id}>
                              Start thread <ArrowUpRight />
                            </a>
                          ) : (
                            <span>Revision unavailable</span>
                          )}
                        </>
                      ) : (
                        <span>
                          {turn?.state === 'claimed'
                            ? 'Testing checkout…'
                            : 'No verified result'}
                        </span>
                      )}
                    </section>
                  );
                })}
            </article>
          );
        })}
        {live && (
          <article className="incoming">
            <div className="author">
              <i className="signal" data-state="Running" />
              {t.harness} · {live.stop_requested ? 'Stopping' : 'Running'}
            </div>
            <MessageBody text={live.partial || 'Waiting for output…'} />
          </article>
        )}
      </div>
    </div>
  );
}

function Details({
  t,
  data,
  log,
  act,
  choose,
  beside,
  child,
  close,
}: {
  t: Thread;
  data: Inbox;
  log: Transcript;
  act: (action: string, id?: string, device?: string) => void;
  choose: Props['choose'];
  beside: Props['beside'];
  child: Props['child'];
  close: () => void;
}) {
  const profile = data.profiles.find((e) => e.id === t.environment_id);
  const family = data.threads.filter(
    (r) => r.id === t.parent_id || r.parent_id === t.id
  );
  const revision = data.revisions.find((r) => r.id === t.role_id);
  const delegates = data.revisions.filter((r) =>
    revision?.children.includes(r.id)
  );
  const [requestKey] = useState(() => crypto.randomUUID());
  const [requestError, requestFailed] = useState('');
  const [requesting, setRequesting] = useState(false);
  const [machine, setMachine] = useState(t.controller || '');
  const closed = t.state === 'archived';
  return (
    <div className="ak-pop details" role="region" aria-label="Thread details">
      <div className="details-head">
        <strong>Thread details</strong>
        <button className="icon-btn" aria-label="Close details" onClick={close}>
          <X />
        </button>
      </div>
      <div className="details-body">
        <dl>
          {[
            ['Role', t.role],
            ['Harness', t.harness],
            ['Target', t.target],
            ...(['Chat', 'Cloud sandbox'].includes(t.target)
              ? [['Account', t.account || 'default']]
              : []),
            ['Tokens', t.spent.toLocaleString()],
          ].map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>

        {profile && (
          <p>
            {profile.name} · v{profile.revision} ·{' '}
            {profile.revoked
              ? 'Revoked'
              : t.account || (profile.review ? 'default' : profile.profile)}
          </p>
        )}
        {profile?.review && (
          <>
            <p>
              {profile.review.repository} · {profile.review.ref}
            </p>
            <p>
              {profile.review.model} · {profile.review.effort} · Read only
            </p>
            {t.checkout_sha && (
              <p style={{ overflowWrap: 'anywhere' }}>{t.checkout_sha}</p>
            )}
            <a href={'/environments?from=' + profile.id}>Copy as revision ↗</a>
          </>
        )}
        {t.target !== 'Chat' &&
          t.target !== 'Cloud sandbox' &&
          t.target !== 'Owner inbox' &&
          !closed && (
            <div className="assign">
              <Choice
                aria-label="Assigned machine"
                value={machine}
                onChange={(e) => setMachine(e.target.value)}
              >
                <option value="">Choose machine</option>
                {data.devices
                  .filter(
                    (d) =>
                      supports(d, t.harness) &&
                      (t.target !== 'SSH host' ||
                        d.features.includes('SSH host'))
                  )
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
              </Choice>
              <button
                disabled={!machine || machine === t.controller || !!t.running}
                onClick={() => act('assign', '', machine)}
              >
                Assign
              </button>
              <a href="/machines?pair=1">Pair a machine ↗</a>
            </div>
          )}
        <h3>Agent threads</h3>
        {family.map((r) => (
          <div key={r.id} className="relative-thread">
            <button onClick={() => choose(r.id)}>
              <i className="signal" data-state={status(r)} />
              <span>
                {r.id === t.parent_id ? 'Parent' : 'Child'} · {r.title}
              </span>
            </button>
            <button
              aria-label={'Split with ' + r.title}
              title="Open beside"
              onClick={() => beside(r.id)}
            >
              <Columns2 />
            </button>
          </div>
        ))}
        {!closed && t.depth < 3 && (
          <button onClick={child}>
            <GitBranch />
            New child thread
          </button>
        )}
        {delegates.length > 0 && !closed && (
          <details>
            <summary>Propose a child task</summary>
            <form
              method="post"
              action="/roles"
              onSubmit={async (e) => {
                e.preventDefault();
                if (requesting) return;
                const form = e.currentTarget;
                const body = new URLSearchParams();
                new FormData(form).forEach((value, key) =>
                  body.append(key, String(value))
                );
                body.set('action', 'request');
                setRequesting(true);
                requestFailed('');
                try {
                  const response = await fetch('/roles', {
                    method: 'POST',
                    body,
                  });
                  if (new URL(response.url).pathname === '/sign-in') {
                    location.assign('/sign-in');
                    return;
                  }
                  if (!response.ok) throw Error();
                  if (form.isConnected) go('/roles#decisions');
                } catch {
                  requestFailed(
                    'Unable to request a decision. Check the task and role, then retry.'
                  );
                } finally {
                  setRequesting(false);
                }
              }}
            >
              <input type="hidden" name="id" value={t.id} />
              <input type="hidden" name="key" value={requestKey} />
              <label>
                Worker
                <Choice aria-label="Role" name="role">
                  {delegates.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} v{r.revision}
                    </option>
                  ))}
                </Choice>
              </label>
              <label>
                Task title
                <input name="title" required maxLength={120} />
              </label>
              <label>
                Assignment
                <textarea name="task" required maxLength={2000} />
              </label>
              {requestError && <p role="alert">{requestError}</p>}
              <button disabled={requesting} name="action" value="request">
                Request decision
              </button>
            </form>
          </details>
        )}
        <h3>Controls</h3>
        <button
          disabled={!!t.running}
          onClick={() => act(t.state === 'active' ? 'sleeping' : 'active')}
        >
          {t.state === 'active' ? 'Sleep' : closed ? 'Reopen' : 'Wake'}
        </button>
        {!closed && (
          <button disabled={!!t.running} onClick={() => act('archived')}>
            <Archive />
            Archive
          </button>
        )}
        <details>
          <summary>Activity · {log.events.length}</summary>
          {log.events.map((e) => (
            <p key={e.id}>
              {new Date(e.at).toLocaleTimeString()} · {e.event}
            </p>
          ))}
        </details>
        {log.messages.length > 0 && (
          <a
            href={
              '/activity?message=' +
              (
                [...log.messages].reverse().find((m) => m.actor === 'Owner') ||
                log.messages.at(-1)
              )?.id
            }
          >
            View trace <ArrowUpRight />
          </a>
        )}
      </div>
    </div>
  );
}

export function Pane(props: Props) {
  const {
    spec,
    selected,
    focus,
    inbox,
    mobile,
    multi,
    choose,
    child,
    split,
    leading,
    layoutActions,
    close,
  } = props;
  const [details, inspect] = useState(false);
  const [arrange, layoutMenu] = useState(false);
  const t = inbox?.threads.find((v) => v.id === spec.id);
  const log = inbox?.logs[spec.id];
  const [error, setError] = useState('');
  const [sending, busy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!selected) {
      inspect(false);
      layoutMenu(false);
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role=listbox]')) {
        inspect(false);
        layoutMenu(false);
      }
    };
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [selected]);
  async function act(action: string, messageId = '', device = '') {
    if (sending) return;
    busy(true);
    setError('');
    try {
      await post({ thread: spec.id, action, messageId, device });
      props.refresh();
      if (action !== 'ack') inspect(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      busy(false);
    }
  }
  async function send(data: Record<string, string>, clear: () => void) {
    if (sending) return;
    busy(true);
    setError('');
    try {
      const next = await post(data);
      clear();
      props.refresh();
      if (alive.current && next !== spec.id) {
        props.sent(next, data.action === 'forward');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      busy(false);
    }
  }
  const [waited, wait] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => wait(true), 1800);
    return () => clearTimeout(timer);
  }, []);
  const pending = spec.id && (!t || !log);
  const readonly = t && t.state === 'archived';
  return (
    <section
      className="ak-pane"
      data-selected={selected}
      hidden={mobile && multi && !selected}
      aria-label={t?.title || 'New thread'}
      onFocusCapture={focus}
      onPointerDown={focus}
    >
      <header className="pane-head">
        {leading}
        <div className="pane-name">
          {t && log && (
            <button
              aria-label="Thread details"
              title={t.title + ' · ' + t.role + ' · ' + status(t)}
              aria-expanded={details}
              onClick={() => inspect(!details)}
            >
              <span>{t.title}</span>
              <ChevronDown />
              {status(t) !== 'Open' && (
                <small>
                  <i className="signal" data-state={status(t)} />
                  {status(t)}
                </small>
              )}
            </button>
          )}
        </div>
        {!multi && (
          <button aria-label="Split view" title="Split view" onClick={split}>
            <PanelRight />
          </button>
        )}
        {multi && !mobile && (
          <button
            title="Pane layout"
            aria-label="Pane layout"
            aria-expanded={arrange}
            onClick={() => layoutMenu(!arrange)}
          >
            <Ellipsis />
          </button>
        )}
        {multi && (
          <button title="Close pane" aria-label="Close pane" onClick={close}>
            <X />
          </button>
        )}
      </header>
      {arrange && multi && !mobile && (
        <>
          <button
            className="detail-backdrop"
            aria-label="Dismiss pane menu"
            onClick={() => layoutMenu(false)}
          />
          <div
            className="ak-pop layout-actions"
            onClick={() => layoutMenu(false)}
          >
            {layoutActions}
          </div>
        </>
      )}
      {error && (
        <div className="ak-error" role="alert">
          {error}
          <button onClick={() => setError('')} aria-label="Dismiss error">
            <X />
          </button>
        </div>
      )}
      {details && t && inbox && log && (
        <>
          <button
            className="detail-backdrop"
            aria-label="Dismiss details"
            onClick={() => inspect(false)}
          />
          <Details
            t={t}
            data={inbox}
            log={log}
            {...{ act, choose, child }}
            beside={props.beside}
            close={() => inspect(false)}
          />
        </>
      )}
      {!inbox || pending ? (
        <div className="thread-empty">
          {waited && inbox && !t
            ? 'Thread unavailable. Choose a thread from the sidebar.'
            : 'Loading…'}
        </div>
      ) : (
        <>
          {t && log && <Messages thread={t} {...{ log, inbox, act, choose }} />}
          {t?.workflow && !readonly ? (
            <ReviewProgress
              t={t}
              choose={choose}
              stop={() => void act('cancel-workflow')}
            />
          ) : readonly ? (
            <div className="readonly-note">
              <button onClick={() => act('active')}>
                Reopen archived thread
              </button>
            </div>
          ) : (
            <Composer
              child={child}
              {...{ spec, t, log, inbox, send, sending, act, choose }}
              assign={() => inspect(true)}
              split={multi}
              other={props.other}
            />
          )}
        </>
      )}
    </section>
  );
}

type Setup = {
  account?: string;
  role: string;
  harness: string;
  device: string;
  target: string;
  revision: string;
  environment: string;
  title: string;
};
function Composer({
  spec,
  t,
  log,
  inbox,
  send,
  sending,
  act,
  choose,
  assign,
  split,
  other,
  child,
}: {
  child: () => void;
  spec: PaneSpec;
  t?: Thread;
  log?: Transcript;
  inbox: Inbox;
  send: (data: Record<string, string>, clear: () => void) => Promise<void>;
  sending: boolean;
  act: (action: string, id: string) => void;
  choose: Props['choose'];
  assign: () => void;
  split: boolean;
  other?: string;
}) {
  const { devices, revisions, profiles, threads } = inbox;
  const cloudProfiles = profiles.filter((v) => v.review && !v.revoked);
  const parent = threads.find((r) => r.id === (t?.parent_id || spec.parent));
  const storage =
    'ak.composer.' + keyFor(spec) + (spec.revision ? '.' + spec.revision : '');
  const [body, edit] = useState(() => sessionStorage.getItem(storage) || '');
  const [implementation, showImplementation] = useState(false);
  const [advanced, more] = useState(!!spec.advanced || !!spec.revision);
  const [handoff, showHandoff] = useState(false);
  const areaRef = useRef<HTMLFormElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!advanced) return;
    const dismiss = (e: PointerEvent) => {
      if (
        e.target instanceof Element &&
        e.target.closest('[role=listbox], [data-radix-popper-content-wrapper]')
      )
        return;
      if (e.target instanceof Node && !areaRef.current?.contains(e.target))
        more(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role=listbox]')) {
        more(false);
        add.current?.focus();
      }
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [advanced]);
  function destination(id: string) {
    route(id);
    sessionStorage.setItem(storage + '.to', id);
    rekey(crypto.randomUUID());
    more(false);
    requestAnimationFrame(() => entry.current?.focus());
  }

  const [recipient, route] = useState(
    () => sessionStorage.getItem(storage + '.to') || ''
  );
  const [setup, set] = useState<Setup>(() => {
    const saved = sessionStorage.getItem(storage + '.options');
    if (saved) return JSON.parse(saved);
    if (spec.cloud)
      return {
        role: 'Reviewer',
        harness: 'Claude Code',
        device: '',
        target: 'Cloud sandbox',
        revision: '',
        environment: spec.cloud,
        title: '',
      };
    if (!spec.parent && !spec.revision && !spec.advanced)
      return {
        role: 'Chat',
        harness: 'Claude Code',
        device: '',
        target: 'Chat',
        revision: '',
        environment: '',
        title: '',
      };
    const host = devices.find((d) => d.id === parent?.controller) || devices[0];
    const chosen = revisions.find((r) => r.id === spec.revision);
    const harness =
      chosen?.harness ||
      (host && ['Claude Code', 'Codex'].find((h) => supports(host, h))) ||
      'Manual';
    return {
      role: spec.parent ? 'Developer' : 'Product manager',
      harness,
      device: host && supports(host, harness) ? host.id : '',
      target: host || chosen ? 'Mac controller' : 'Owner inbox',
      revision: spec.revision || '',
      environment: '',
      title: '',
    };
  });
  const [key, rekey] = useState(
    () => sessionStorage.getItem(storage + '.request') || crypto.randomUUID()
  );
  const entry = useRef<HTMLTextAreaElement>(null);
  const revision = revisions.find((r) => r.id === setup.revision);
  const harness = revision?.harness || setup.harness;
  const target = revision ? 'Mac controller' : setup.target;
  const cloud = (t?.target || target) === 'Cloud sandbox';
  const chat = (t?.target || target) === 'Chat';
  const selectedProfile = profiles.find(
    (v) =>
      v.id === (t?.environment_id || revision?.environment || setup.environment)
  );
  const defaultAccount = 'default';
  const account = t?.account || setup.account || defaultAccount;
  const scope = chat ? 'chat' : cloud ? selectedProfile?.id : '';
  const accounts = (inbox.credentials || []).filter(
    (c) => c.provider === 'claude'
  );
  const otherProviders = accounts.filter(
    (c) => c.alias !== account && c.status !== 'Expired'
  );
  const [checkCount, refreshCheck] = useState(0);
  const [apiBilling, setApiBilling] = useState(false);
  const [showChoices, setShowChoices] = useState(false);
  const checkId = scope + '/' + account + '/' + checkCount;
  const [check, setCheck] = useState<{
    id: string;
    configured: boolean;
    detail: string;
    state: string;
    billing?: string;
  }>();
  useEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    fetch(
      '/api/chat?chat-ready=1&environment=' +
        encodeURIComponent(scope) +
        '&account=' +
        encodeURIComponent(account),
      { signal: controller.signal, cache: 'no-store' }
    )
      .then((r) => r.json())
      .then((data) => {
        if (!controller.signal.aborted) setCheck({ ...data, id: checkId });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setCheck({
            id: checkId,
            configured: false,
            state: 'unavailable',
            detail: 'Could not check the connection. Please retry.',
          });
      });
    return () => controller.abort();
  }, [scope, account, checkId]);
  const ready = check?.id === checkId ? check : undefined;
  const setupLink =
    ready?.state === 'github'
      ? '/credentials?environment=' + encodeURIComponent(scope || 'chat')
      : '/providers';
  const blocked = !!scope && !ready?.configured;

  const currentDevice = devices.find(
    (d) => d.id === (t ? t.controller : setup.device)
  );
  const eligible = devices.filter(
    (d) =>
      supports(d, harness) &&
      (target !== 'SSH host' || d.features.includes('SSH host'))
  );

  const live = log?.turns.find((v) => v.state === 'claimed');
  const destinations = threads.filter(
    (r) => r.id !== t?.id && r.state !== 'archived'
  );
  const to = destinations.find((r) => r.id === recipient);
  function update(text: string) {
    if (sending) return;
    edit(text);
    sessionStorage.setItem(storage, text);
    rekey(crypto.randomUUID());
  }
  function patch(changes: Partial<Setup>) {
    const value = { ...setup, ...changes };
    const rev = revisions.find((r) => r.id === value.revision);
    if (changes.role && changes.role !== 'Chat' && value.target === 'Chat')
      value.target = 'Mac controller';
    if (
      changes.harness &&
      changes.harness !== 'Claude Code' &&
      value.target === 'Chat'
    )
      value.target =
        changes.harness === 'Manual' ? 'Owner inbox' : 'Mac controller';
    if (changes.target === 'Owner inbox') value.harness = 'Manual';
    if (
      value.role === 'Chat' &&
      (changes.environment ||
        !['Claude Code', 'Codex'].includes(value.harness) ||
        rev)
    )
      value.role = 'Product manager';
    if (
      changes.role === 'Chat' &&
      !['Claude Code', 'Codex'].includes(value.harness)
    )
      value.harness = 'Claude Code';
    if (
      changes.role === 'Chat' &&
      !['Mac controller', 'SSH host'].includes(value.target)
    )
      value.target = 'Chat';
    const h = rev?.harness || value.harness;
    if (rev || (h !== 'Manual' && value.target === 'Owner inbox'))
      value.target = 'Mac controller';
    if (value.target !== setup.target || changes.revision !== undefined)
      value.environment = '';
    if (!['Cloud sandbox', 'Chat'].includes(value.target)) delete value.account;
    if (value.target === 'Chat') {
      value.harness = 'Claude Code';
      value.device = '';
      value.role = 'Chat';
      value.environment = '';
    } else if (value.target === 'Cloud sandbox') {
      value.device = '';
      value.harness = 'Claude Code';
      if (setup.target !== value.target) {
        value.environment = cloudProfiles[0]?.id || '';
        value.role = 'Reviewer';
      }
    } else if (value.target === 'Owner inbox' || changes.device === '')
      value.device = '';
    else if (
      !devices.some(
        (d) =>
          d.id === value.device &&
          supports(d, h) &&
          (value.target !== 'SSH host' || d.features.includes('SSH host'))
      )
    )
      value.device =
        devices.find(
          (d) =>
            supports(d, h) &&
            (value.target !== 'SSH host' || d.features.includes('SSH host'))
        )?.id || '';

    set(value);
    sessionStorage.setItem(storage + '.options', JSON.stringify(value));
    rekey(crypto.randomUUID());
  }
  function submit() {
    if (
      sending ||
      (!body.trim() && (t || !setup.title.trim())) ||
      (recipient && !to)
    )
      return;
    if (blocked && !recipient) return;
    if (!t && cloud && !cloudProfiles.some((v) => v.id === setup.environment))
      return;

    more(false);
    const data: Record<string, string> = t
      ? { thread: t.id, action: recipient ? 'forward' : 'send', recipient }
      : {
          ...setup,
          parent: spec.parent || '',
          action: 'launch',
          target,
          harness,
        };
    sessionStorage.setItem(storage + '.request', key);
    void send(
      { ...data, message: body.trim(), request: key, runOnSend: '1' },
      () => {
        for (const suffix of ['', '.options', '.request', '.to'])
          sessionStorage.removeItem(storage + suffix);
        edit('');
        route('');
        rekey(crypto.randomUUID());
      }
    );
  }
  useLayoutEffect(() => {
    const area = entry.current;
    if (area) {
      area.style.height = 'auto';
      area.style.height = area.scrollHeight + 'px';
    }
  }, [body]);
  const suggestions = threads
    .filter((r) => r.id !== other && r.state !== 'archived')
    .slice(0, 3);
  const title = revision
    ? revision.name + ' v' + revision.revision
    : setup.role;
  const unassigned = t
    ? t.target !== 'Owner inbox' && !t.controller
    : target !== 'Owner inbox' && !setup.device;
  const threadName = to?.title || t?.title;
  const form = (
    <form
      className="ak-editor"
      ref={areaRef}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {!t && (
        <div className="machine-bar">
          <Pick
            label="Machine"
            text={
              chat
                ? 'Chat'
                : cloud
                  ? 'Cloudflare'
                  : target === 'Owner inbox'
                    ? target
                    : currentDevice?.name || 'Assign later'
            }
            icon={
              chat ? (
                <Bot />
              ) : cloud ? (
                <Cloud />
              ) : target === 'Owner inbox' ? (
                <InboxIcon />
              ) : (
                <Laptop />
              )
            }
            value={
              chat
                ? 'chat'
                : cloud
                  ? 'cloud'
                  : target === 'Owner inbox'
                    ? 'owner'
                    : setup.device
            }
            onChange={(v) =>
              patch({
                device: ['owner', 'cloud', 'chat'].includes(v) ? '' : v,
                target:
                  v === 'chat'
                    ? 'Chat'
                    : v === 'cloud'
                      ? 'Cloud sandbox'
                      : v === 'owner'
                        ? 'Owner inbox'
                        : target === 'SSH host'
                          ? target
                          : 'Mac controller',
              })
            }
          >
            {!revision && <option value="chat">Chat</option>}
            {!revision && <option value="cloud">Cloudflare</option>}
            {!revision && <option value="owner">Owner inbox</option>}
            {eligible.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
            <option value="">Assign later</option>
          </Pick>

          {cloud && cloudProfiles.length > 0 && (
            <Pick
              label="Review environment"
              icon={null}
              text={
                selectedProfile
                  ? selectedProfile.name + ' v' + selectedProfile.revision
                  : 'Choose environment'
              }
              value={setup.environment}
              onChange={(v) => patch({ environment: v })}
            >
              <option value="">Choose environment</option>
              {cloudProfiles.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} v{v.revision} · {v.review?.repository}
                </option>
              ))}
            </Pick>
          )}
          {!cloud && selectedProfile && (
            <button
              type="button"
              title="Environment"
              onClick={() => more(true)}
            >
              {selectedProfile.name}
            </button>
          )}
          {!cloud &&
            !chat &&
            (revision ||
              setup.role !== (parent ? 'Developer' : 'Product manager')) && (
              <button type="button" title="Role" onClick={() => more(true)}>
                {title}
              </button>
            )}
        </div>
      )}
      {advanced && (
        <div className="ak-pop compose-menu">
          {t ? (
            <div className="thread-actions">
              {t.depth < 3 && (
                <button
                  type="button"
                  onClick={() => {
                    more(false);
                    child();
                  }}
                >
                  <GitBranch />
                  New child thread
                </button>
              )}
              {destinations.length > 0 && (
                <>
                  <button
                    type="button"
                    aria-expanded={handoff}
                    onClick={() => showHandoff(!handoff)}
                  >
                    <Route />
                    Send to thread
                    <ChevronDown />
                  </button>
                  {handoff && (
                    <Choice
                      aria-label="Destination"
                      value={recipient}
                      onChange={(e) => destination(e.target.value)}
                    >
                      <option value="">This thread</option>
                      {destinations.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.title}
                        </option>
                      ))}
                    </Choice>
                  )}
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  more(false);
                  assign();
                }}
              >
                <Bot />
                Thread details
              </button>
            </div>
          ) : (
            <>
              <div className="options-title">
                Thread settings
                <button
                  className="icon-btn"
                  type="button"
                  aria-label="Close thread settings"
                  onClick={() => more(false)}
                >
                  <X />
                </button>
              </div>
              <fieldset className="ak-fields" disabled={sending}>
                <div className="role-choice">
                  <span>Role</span>
                  <Pick
                    label="Role"
                    text={title}
                    icon={<GitBranch />}
                    value={setup.revision || setup.role}
                    onChange={(r) =>
                      patch(
                        inbox.roles.includes(r)
                          ? { role: r, revision: '' }
                          : { revision: r }
                      )
                    }
                  >
                    {!cloud && revisions.length > 0 && (
                      <optgroup label="Published roles">
                        {revisions.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name} v{r.revision} · {r.harness}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <optgroup label="Custom setup">
                      {inbox.roles.map((r) => (
                        <option key={r}>{r}</option>
                      ))}
                    </optgroup>
                  </Pick>
                </div>
                <label>
                  Thread title
                  <input
                    aria-label="Thread title"
                    maxLength={120}
                    value={setup.title}
                    onChange={(e) => patch({ title: e.target.value })}
                    placeholder="Use the first message"
                  />
                </label>

                <label>
                  Preferred environment
                  <Choice
                    aria-label="Preferred environment"
                    disabled={!!revision}
                    value={target}
                    onChange={(e) => patch({ target: e.target.value })}
                  >
                    <option>Chat</option>
                    <option>Owner inbox</option>
                    <option>Mac controller</option>
                    <option value="Cloud sandbox">Cloudflare</option>
                    <option
                      disabled={
                        !devices.some((d) => d.features.includes('SSH host'))
                      }
                    >
                      SSH host
                    </option>
                  </Choice>
                </label>
                <label>
                  Environment revision
                  <Choice
                    aria-label="Environment revision"
                    name="environment"
                    disabled={!!revision || chat}
                    value={revision?.environment || setup.environment}
                    onChange={(e) => patch({ environment: e.target.value })}
                  >
                    <option value="">
                      {cloud ? 'Choose environment' : 'Default'}
                    </option>
                    {profiles
                      .filter(
                        (v) =>
                          !v.revoked &&
                          v.target === target &&
                          v.profile !== 'gateway' &&
                          (!cloud || !!v.review)
                      )
                      .map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name} v{v.revision} · {v.target}
                        </option>
                      ))}
                  </Choice>
                </label>
              </fieldset>
              <div className="options-end">
                {cloud ? (
                  <a href="/environments?new=1&cloud=1">Configure Cloudflare</a>
                ) : (
                  <a href="/machines?pair=1">Pair a machine</a>
                )}
                <button
                  type="button"
                  onClick={() => {
                    more(false);
                    entry.current?.focus();
                  }}
                >
                  Done
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {recipient && (
        <button
          type="button"
          className="target-chip"
          onClick={() => destination('')}
          title="Remove destination"
        >
          <Route />
          <span>To {to?.title || 'unavailable thread'}</span>
          <X />
        </button>
      )}
      <textarea
        aria-label="Message"
        ref={entry}
        onFocus={() => more(false)}
        value={body}
        rows={1}
        disabled={sending}
        maxLength={8000}
        placeholder={
          to
            ? 'Message ' + to.title + '…'
            : t
              ? 'Send a follow-up…'
              : spec.parent
                ? 'Describe the task for this child…'
                : chat
                  ? 'Ask a question or describe a cloud environment…'
                  : cloud
                    ? 'Ask Claude to review the codebase…'
                    : 'Describe a task or ask a question…'
        }
        onChange={(e) => update(e.target.value)}
        onKeyDown={(e) => {
          if (
            e.key === 'Enter' &&
            !e.shiftKey &&
            !e.nativeEvent.isComposing &&
            (localStorage.getItem('ak.enter') !== 'modifier' ||
              e.metaKey ||
              e.ctrlKey)
          ) {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
      />

      <fieldset className="ak-tools" disabled={sending}>
        <button
          type="button"
          ref={add}
          className="opt-btn"
          aria-label={t ? 'Thread actions' : 'Thread settings'}
          title={t ? 'Thread actions' : 'Thread settings'}
          aria-expanded={advanced}
          onClick={() => {
            more(!advanced);
            showHandoff(false);
          }}
        >
          <Plus />
        </button>
        {!t &&
          (chat || cloud) &&
          (accounts.length ? (
            <Pick
              label="Provider account"
              text={account}
              icon={<KeyRound />}
              value={setup.account || ''}
              onChange={(v) => patch({ account: v })}
            >
              <option value="">Suggested · {defaultAccount}</option>
              {accounts.map((c) => (
                <option
                  key={c.alias}
                  value={c.alias}
                  disabled={c.status === 'Expired'}
                >
                  {c.alias}
                  {c.status === 'Active' ? '' : ' · ' + c.status}
                </option>
              ))}
            </Pick>
          ) : (
            <a href={setupLink}>Link account ↗</a>
          ))}
        {!t ? (
          <Pick
            label="Harness"
            text={harness}
            icon={null}
            value={harness}
            disabled={!!revision || cloud}
            onChange={(h) => patch({ harness: h })}
          >
            {inbox.harnesses.map((h) => (
              <option
                key={h}
                disabled={
                  ['Pi', 'Antigravity'].includes(h) &&
                  !devices.some((d) => supports(d, h))
                }
              >
                {h}
              </option>
            ))}
          </Pick>
        ) : (
          <button
            className="runtime"
            title={t.role + ' · ' + (currentDevice?.name || t.target)}
            type="button"
            onClick={assign}
          >
            {t.harness}
          </button>
        )}
        {t &&
          live &&
          ['Claude Code', 'Codex', 'Pi', 'Antigravity'].includes(t.harness) && (
            <button
              type="button"
              disabled={!!live.stop_requested && !cloud && !chat}
              className="stop"
              onClick={() => act('stop', live.message)}
            >
              <Square />
              {live.stop_requested && (cloud || chat) ? 'Retry Stop' : 'Stop'}
            </button>
          )}
        <button
          className="go"
          type="submit"
          disabled={
            sending ||
            (blocked && !recipient) ||
            (!t &&
              cloud &&
              !cloudProfiles.some((v) => v.id === setup.environment)) ||
            (!body.trim() && (!!t || !setup.title.trim())) ||
            (!!recipient && !to)
          }
          aria-label={
            recipient
              ? 'Send to destination'
              : !t && !body.trim()
                ? 'Create thread'
                : 'Send message'
          }
          title={
            recipient
              ? 'Send to ' + threadName
              : !body.trim() && !t
                ? 'Create thread'
                : 'Send message'
          }
        >
          {!body.trim() && !t && setup.title.trim() ? (
            'Create thread'
          ) : (
            <ArrowUp />
          )}
        </button>
      </fieldset>
    </form>
  );

  const review = selectedProfile?.review;
  const hint = blocked ? (
    <div className="ak-hint">
      {ready?.detail || 'Checking environment…'}{' '}
      {ready && (
        <>
          <a href={setupLink}>Set up credentials ↗</a> ·{' '}
          <button type="button" onClick={() => refreshCheck((n) => n + 1)}>
            Check again
          </button>
        </>
      )}
    </div>
  ) : chat ? (
    <div className="ak-hint">
      No repository attached · Cloudflare · Opus 5.5 · medium · {account} ·{' '}
      {ready?.billing} · Runs on send
    </div>
  ) : (t?.role || setup.role) === 'Chat' && currentDevice ? (
    <div className="ak-hint">
      Chat on {currentDevice.name} · Approve on the{' '}
      <a href="/machines">controller ↗</a>
    </div>
  ) : cloud ? (
    <div className="ak-hint">
      {review && !selectedProfile?.revoked ? (
        <>
          {review.repository} · {t?.checkout_sha?.slice(0, 12) || review.ref} ·{' '}
          {modelTitle(review.model)} · {review.effort} · {account}
          <br />
          Read only · {ready?.billing} · Runs on send ·{' '}
          <a href={'/environments?from=' + selectedProfile?.id}>
            Environment ↗
          </a>
        </>
      ) : (
        <a href="/environments?new=1&cloud=1">
          Configure a Cloudflare review environment →
        </a>
      )}
    </div>
  ) : unassigned ? (
    <div className="ak-hint">
      {t ? (
        <button onClick={assign}>Assign a machine to run queued work →</button>
      ) : (
        <a href="/machines?pair=1">Pair a machine to run this thread →</a>
      )}
    </div>
  ) : null;
  const editor = (
    <div className="reply">
      {form}
      {hint}
    </div>
  );
  if (t) return editor;
  if (implementation)
    return (
      <Implementation
        inbox={inbox}
        close={() => showImplementation(false)}
        send={send}
        sending={sending}
        initial={body}
      />
    );
  if (blocked && !showChoices)
    return (
      <div className="ak-start">
        <section className="agent-setup">
          <div className="agent-scope">
            <Cloud size={16} />{' '}
            {chat
              ? 'Chat'
              : selectedProfile?.name + ' v' + selectedProfile?.revision}
          </div>
          {!ready ? (
            <p role="status">Checking your connection…</p>
          ) : (
            <>
              <h1>
                {ready.state === 'expired'
                  ? 'Renew your credential'
                  : ready.state === 'github'
                    ? 'Connect GitHub'
                    : ready.state === 'unavailable'
                      ? 'Check your connection'
                      : 'Connect Claude'}
              </h1>
              <p>{ready.detail}</p>
              {otherProviders.length > 0 && ready.state !== 'github' && (
                <div className="agent-options">
                  {otherProviders.map((p) => (
                    <button
                      type="button"
                      key={p.alias}
                      onClick={() => patch({ account: p.alias })}
                    >
                      <Bot size={18} />
                      <strong>Use {p.alias}</strong>
                      <small>Connected provider</small>
                    </button>
                  ))}
                </div>
              )}
              {['missing_binding', 'unlinked'].includes(ready.state) && (
                <>
                  <div className="agent-options">
                    {[false, true].map((api) => (
                      <button
                        type="button"
                        key={String(api)}
                        aria-pressed={apiBilling === api}
                        onClick={() => setApiBilling(api)}
                      >
                        {api ? <KeyRound size={18} /> : <Bot size={18} />}
                        <strong>
                          {api ? 'Anthropic API key' : 'Claude subscription'}
                        </strong>
                        <small>
                          {api ? 'Pay per token' : 'Use your Claude plan'}
                        </small>
                      </button>
                    ))}
                  </div>
                  <ol>
                    <li>
                      {apiBilling ? (
                        <>
                          Create an API key in the{' '}
                          <a
                            href="https://platform.claude.com/settings/keys"
                            target="_blank"
                            rel="noreferrer"
                          >
                            Claude Console ↗
                          </a>
                          .
                        </>
                      ) : (
                        <>
                          Run <code>claude setup-token</code> in your terminal
                          and sign in.
                        </>
                      )}
                    </li>
                    <li>
                      Save it in{' '}
                      <a
                        href="https://dash.cloudflare.com/"
                        target="_blank"
                        rel="noreferrer"
                      >
                        Cloudflare Secrets Store ↗
                      </a>
                      . Bind it to <code>agent-kit-compute</code> as{' '}
                      <code>
                        {apiBilling
                          ? 'AK_OWNER_ANTHROPIC_BLUE'
                          : 'AK_OWNER_CLAUDE_BLUE'}
                      </code>{' '}
                      or use another unused suffix.
                    </li>
                    <li>
                      In <strong>Providers</strong>, link the binding as{' '}
                      <code>{account}</code> and set its expiration.
                    </li>
                  </ol>
                  <p>
                    Keep the value in Cloudflare. Choose your provider
                    independently of the workspace. Messages run automatically
                    on send.
                  </p>
                </>
              )}
              <div className="agent-steps">
                <a
                  className="agent-next"
                  href={
                    setupLink +
                    (apiBilling && setupLink === '/providers'
                      ? '?billing=api'
                      : '')
                  }
                >
                  {ready.state === 'expired'
                    ? 'Rotate credential'
                    : ready.state === 'github'
                      ? 'Set up GitHub'
                      : 'Set up provider'}{' '}
                  <ArrowUpRight size={16} />
                </a>
                <button
                  type="button"
                  onClick={() => refreshCheck((n) => n + 1)}
                >
                  Check again
                </button>
              </div>
              <button
                type="button"
                className="agent-other"
                onClick={() => setShowChoices(true)}
              >
                Choose another environment or machine →
              </button>
            </>
          )}
        </section>
      </div>
    );
  return (
    <>
      <div className="ak-start">
        <div className="launch">
          {parent ? (
            <button className="parent-link" onClick={() => choose(parent.id)}>
              <CornerDownRight />
              {parent.title}
            </button>
          ) : (
            <Bot className="ak-emblem" aria-hidden="true" />
          )}
          <h1>
            {parent
              ? 'What should I delegate?'
              : split
                ? 'Start a thread'
                : 'What should we work on?'}
          </h1>
          {!parent && (
            <button
              type="button"
              className="setup-suggestion flow-open"
              onClick={() => showImplementation(true)}
            >
              <GitBranch size={16} />
              Implement with review
            </button>
          )}
          {chat && !body && !parent && (
            <button
              className="setup-suggestion"
              type="button"
              onClick={() => {
                update(
                  'Set up and test a Cloudflare environment for flooper68/agent-kit on main. Verify Node.js, pnpm, Bun and FFmpeg. Use Opus 5.5 at medium effort.'
                );
                entry.current?.focus();
              }}
            >
              <Cloud /> Set up a cloud environment
            </button>
          )}
          {split && !parent && !body && suggestions.length > 0 && (
            <div className="split-options">
              {suggestions.map((r) => (
                <button key={r.id} onClick={() => choose(r.id)}>
                  <ArrowUpRight />
                  <span>{r.title}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      {editor}
    </>
  );
}
