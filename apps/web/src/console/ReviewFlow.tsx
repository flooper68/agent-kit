import { useState, useRef, useEffect } from 'react';
import {
  ArrowUpRight,
  GitBranch,
  Cloud,
  Laptop,
  Check,
  ArrowLeft,
} from 'lucide-react';
import { Choice } from './Choice';
import { workflowLabels, type Inbox, type Thread } from './model';

export function Implementation({
  inbox,
  close,
  send,
  sending,
  initial,
}: {
  inbox: Inbox;
  close: () => void;
  sending: boolean;
  initial: string;
  send: (data: Record<string, string>, clear: () => void) => Promise<void>;
}) {
  const macs = inbox.profiles.filter((e) => e.mac && !e.revoked);
  const [workspace, setWorkspace] = useState(macs[0]?.id || '');
  const mac = macs.find((m) => m.id === workspace);
  const reviews = inbox.profiles.filter(
    (e) =>
      !e.revoked &&
      e.review &&
      e.review.repository.toLowerCase() === mac?.mac?.repository.toLowerCase()
  );
  const [review, setReview] = useState('');
  const selected = reviews.find((r) => r.id === review) || reviews[0];
  const accounts = inbox.credentials.filter(
    (c) => c.provider === 'claude' && c.status !== 'Expired'
  );
  const [account, setAccount] = useState(
    accounts.find((c) => c.alias === 'default')?.alias ||
      accounts[0]?.alias ||
      ''
  );
  const [limit, setLimit] = useState('3');
  const [task, setTask] = useState(initial);
  const request = useRef(crypto.randomUUID());
  const device = inbox.devices.find((d) => d.id === mac?.mac?.controller);
  return (
    <div className="ak-start">
      <form
        className="ak-implementation"
        onSubmit={(e) => {
          e.preventDefault();
          if (
            !mac ||
            !selected ||
            !device ||
            !task.trim() ||
            sending ||
            !account
          )
            return;
          void send(
            {
              action: 'launch',
              target: 'Mac controller',
              device: device.id,
              environment: mac.id,
              harness: 'Codex',
              role: 'Developer',
              reviewEnvironment: selected.id,
              reviewAccount: account,
              reviewLimit: limit,
              runOnSend: '1',
              request: request.current,
              title: task.trim().replace(/\s+/g, ' ').slice(0, 72),
              message: task.trim(),
            },
            () => setTask('')
          );
        }}
      >
        <button type="button" className="flow-back" onClick={close}>
          <ArrowLeft size={15} /> New thread
        </button>
        <h1>Implement with review</h1>
        <p>
          Codex works on a dedicated branch. Claude reviews each pushed commit
          and returns findings to the same Codex session.
        </p>
        {!macs.length ? (
          <div className="flow-info">
            <strong>Connect a Mac workspace</strong>
            <p>
              Register a trusted repository and checks from your paired Mac,
              then start the foreground watcher.
            </p>
            <a href="/machines">Open machine setup ↗</a>
          </div>
        ) : (
          <>
            <label>
              <span>
                <Laptop size={16} /> Implement on Mac
              </span>
              <Choice
                aria-label="Implementation workspace"
                value={workspace}
                onChange={(e) => {
                  setWorkspace(e.target.value);
                  setReview('');
                }}
              >
                {macs.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} v{m.revision}
                  </option>
                ))}
              </Choice>
            </label>
            <small>
              {device?.name} · {mac?.mac?.repository} · Codex / {mac?.profile} ·{' '}
              {mac?.mac?.model || 'Default model'} · {mac?.mac?.effort}
            </small>
            {!selected ? (
              <a href="/environments?new=1&cloud=1">
                Create a Cloudflare environment for this repository ↗
              </a>
            ) : (
              <>
                <label>
                  <span>
                    <Cloud size={16} /> Review on Cloudflare
                  </span>
                  <Choice
                    aria-label="Cloud reviewer"
                    value={selected.id}
                    onChange={(e) => setReview(e.target.value)}
                  >
                    {reviews.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} v{r.revision}
                      </option>
                    ))}
                  </Choice>
                </label>
                <small>
                  {selected.review?.model} · {selected.review?.effort} · Read
                  only · Uses each pushed SHA
                </small>
                {selected.review?.setup && (
                  <details>
                    <summary>Review setup script</summary>
                    <pre>{selected.review.setup}</pre>
                  </details>
                )}
                {!accounts.length ? (
                  <a href="/providers">Connect a Claude provider ↗</a>
                ) : (
                  <>
                    <div className="flow-options">
                      <label>
                        Claude account
                        <Choice
                          aria-label="Review provider"
                          value={account}
                          onChange={(e) => setAccount(e.target.value)}
                        >
                          {accounts.map((c) => (
                            <option key={c.alias} value={c.alias}>
                              {c.alias}
                            </option>
                          ))}
                        </Choice>
                      </label>
                      <label>
                        Round limit
                        <Choice
                          aria-label="Round limit"
                          value={limit}
                          onChange={(e) => setLimit(e.target.value)}
                        >
                          {[1, 2, 3, 4, 5].map((n) => (
                            <option key={n} value={String(n)}>
                              {n}
                            </option>
                          ))}
                        </Choice>
                      </label>
                    </div>
                    <textarea
                      aria-label="Implementation task"
                      placeholder="Describe the change and how to verify it…"
                      value={task}
                      maxLength={6000}
                      onChange={(e) => setTask(e.target.value)}
                      required
                      rows={4}
                    />
                    <p>
                      Starting allows up to {limit} Codex turns and {limit}{' '}
                      cloud reviews, local checks and a draft GitHub PR. Source
                      is shared with Claude. Nothing merges automatically.
                    </p>
                    <button
                      type="submit"
                      className="agent-next"
                      disabled={!task.trim() || !device || sending}
                    >
                      <GitBranch size={16} />{' '}
                      {sending ? 'Starting…' : 'Start implementation'}
                    </button>
                  </>
                )}
              </>
            )}
          </>
        )}
      </form>
    </div>
  );
}

export function ReviewProgress({
  t,
  choose,
  stop,
}: {
  t: Thread;
  choose: (id: string) => void;
  stop: () => void;
}) {
  const w = t.workflow!;
  const current = useRef(w.phase);
  const [notify, setNotify] = useState(
    typeof Notification !== 'undefined' ? Notification.permission : 'denied'
  );
  const terminal = ['approved', 'blocked', 'cancelled'].includes(w.phase);
  useEffect(() => {
    if (
      current.current !== w.phase &&
      terminal &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted' &&
      document.hidden
    ) {
      new Notification('Agent Kit · ' + workflowLabels[w.phase], {
        body: t.title,
        tag: w.parent,
      });
    }
    current.current = w.phase;
  }, [w.phase, w.parent, terminal, t.title]);
  if (t.id !== w.parent)
    return (
      <div className="review-progress">
        <button onClick={() => choose(w.parent)}>
          ← Implementation · {workflowLabels[w.phase]}
        </button>
      </div>
    );
  return (
    <section className="review-progress" aria-label="Review progress">
      <div role="status">
        <GitBranch size={16} />
        <strong>{workflowLabels[w.phase]}</strong> · {w.round} of {w.limit}
        {w.pr && (
          <a href={w.pr} target="_blank" rel="noreferrer">
            Draft PR <ArrowUpRight size={13} />
          </a>
        )}
        {!terminal && notify === 'default' && (
          <button
            type="button"
            onClick={() =>
              void Notification.requestPermission().then(setNotify)
            }
          >
            Notify me
          </button>
        )}
        {!terminal && <button onClick={stop}>Stop workflow</button>}
      </div>
      {w.rounds.map((r) => (
        <div key={r.child}>
          <button onClick={() => choose(r.child)}>
            Review #{r.round} · <code>{r.head.slice(0, 10)}</code>
          </button>
          <span>
            {r.verdict === 'changes_requested'
              ? 'Changes requested'
              : r.verdict === 'approved'
                ? 'Approved'
                : terminal
                  ? 'Stopped'
                  : 'Pending'}
          </span>
          <small>
            <Check size={12} />
            {r.checks}
          </small>
        </div>
      ))}
      {w.reason && <p role="alert">{w.reason}</p>}
      {w.phase === 'approved' && (
        <p>
          Local checks and the draft PR head match the approved commit. Ready
          for owner review.
        </p>
      )}
    </section>
  );
}
