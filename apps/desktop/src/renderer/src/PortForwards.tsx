import { useState } from 'react';
import type { CreatePortForward, PortForward } from '@agent-kit/protocol';
import { useToast } from '@agent-kit/ui';
import {
  Check,
  Copy,
  ExternalLink,
  Globe,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { useAttempt, useSignal } from './hooks.ts';
import { Button, Dialog, Field, IconButton, Input, Spin } from './ui.tsx';
import type { Entry } from './world.ts';

type ActiveForward = PortForward & { localPort: number | null };

// Remote tunnels bind strictly on IPv4 127.0.0.1 so an unrelated local IPv6
// `::1` server cannot shadow a forwarded port when opening `localhost`.
const hostOf = (local: boolean) => (local ? 'localhost' : '127.0.0.1');
const urlOf = (port: number, local: boolean) =>
  `http://${hostOf(local)}:${port}`;

function ForwardPill({
  forward,
  local,
  onStop,
}: {
  forward: ActiveForward;
  local: boolean;
  onStop: () => void;
}) {
  const { addToast } = useToast();
  const [copied, setCopied] = useState(false);
  const { port, localPort, label } = forward;
  const display =
    localPort !== null ? `${hostOf(local)}:${localPort}` : `:${port}`;
  const name = label ? `${label} (${display})` : display;

  const copy = () => {
    if (localPort === null) return;
    const url = urlOf(localPort, local);
    void navigator.clipboard.writeText(url).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
        addToast({ message: `Copied ${url}` });
      },
      () => {}
    );
  };

  return (
    <div
      className="flex max-w-full items-center gap-1.5 rounded-full border border-border/80 bg-card/80 py-0.5 pl-2.5 pr-1 text-xs shadow-xs"
      data-testid={`port-forward-pill-${port}`}
    >
      <span
        aria-hidden="true"
        className="h-1.5 w-1.5 shrink-0 rounded-full bg-success"
      />
      {label && (
        <span className="max-w-[140px] truncate font-medium text-foreground">
          {label}
        </span>
      )}
      <span
        className="font-mono text-[11px] text-muted-foreground"
        data-tip={
          localPort !== null && localPort !== port
            ? `Forwarded from remote port ${port}`
            : undefined
        }
      >
        {display}
        {localPort !== null && localPort !== port && (
          <span className="ml-1 opacity-70">→ :{port}</span>
        )}
      </span>
      <span className="flex items-center gap-0.5 pl-0.5">
        {localPort !== null && (
          <>
            <a
              href={urlOf(localPort, local)}
              target="_blank"
              rel="noreferrer"
              aria-label={`Open ${name} in browser`}
              data-tip={`Open ${urlOf(localPort, local)}`}
              className="inline-flex h-5 items-center gap-1 rounded-full px-1.5 text-[11px] font-medium text-foreground transition-colors hover:bg-accent"
            >
              Open
              <ExternalLink size={11} strokeWidth={1.75} />
            </a>
            <button
              type="button"
              aria-label={`Copy URL for ${name}`}
              data-tip="Copy URL"
              className="inline-flex h-5 w-5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              onClick={copy}
            >
              {copied ? (
                <Check size={11} strokeWidth={2} />
              ) : (
                <Copy size={11} strokeWidth={1.75} />
              )}
            </button>
          </>
        )}
        <button
          type="button"
          aria-label={`Stop forwarding port ${port}`}
          data-tip="Stop forwarding"
          className="inline-flex h-5 w-5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          onClick={onStop}
        >
          <X size={11} strokeWidth={1.75} />
        </button>
      </span>
    </div>
  );
}

/** Active port forward pills shown above the composer when a thread has forwards. */
export function PortForwardsBar({
  entry: { client, thread },
  onAdd,
}: {
  entry: Entry;
  onAdd: () => void;
}) {
  useSignal(client.changed);
  const attempt = useAttempt();
  const forwards = client.forwardsOf(thread.id);
  if (!forwards.length || client.state !== 'online') return null;

  return (
    <div
      role="region"
      aria-label="Forwarded ports"
      className="flex flex-wrap items-center gap-1.5 px-0.5"
    >
      {forwards.map((forward) => (
        <ForwardPill
          key={forward.id}
          forward={forward}
          local={client.local && !forward.remote}
          onStop={() =>
            void attempt(client.call('DELETE', `forwards/${forward.id}`))
          }
        />
      ))}
      <button
        type="button"
        aria-label="Forward another port"
        data-tip="Forward another port"
        className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-dashed border-border/80 text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground"
        onClick={onAdd}
      >
        <Plus size={12} strokeWidth={1.75} />
      </button>
    </div>
  );
}

/** Dialog for manually forwarding a TCP port from a thread's machine. */
export function ForwardPortDialog({
  entry: { client, thread },
  onClose,
}: {
  entry: Entry;
  onClose: () => void;
}) {
  useSignal(client.changed);
  const attempt = useAttempt();
  const { addToast } = useToast();
  const forwards = client.forwardsOf(thread.id);
  const [portText, setPortText] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = () => {
    if (busy) return;
    const trimmed = portText.trim();
    const port = Number(trimmed);
    if (!trimmed || !Number.isInteger(port) || port < 1 || port > 65535) {
      setProblem('Enter a port number from 1 to 65535.');
      return;
    }
    setBusy(true);
    setProblem(null);
    const body: CreatePortForward = {
      threadId: thread.id,
      port,
      ...(label.trim() && { label: label.trim() }),
    };
    client
      .call<PortForward>('POST', 'forwards', body)
      .then(
        () => {
          setPortText('');
          setLabel('');
          onClose();
        },
        (error) => setProblem((error as Error).message)
      )
      .finally(() => setBusy(false));
  };

  return (
    <Dialog
      title="Forward a port"
      onClose={onClose}
      onSubmit={submit}
      buttons={
        <>
          <Button kind="second" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !portText.trim()}>
            {busy && <Spin size={14} />}
            Forward
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-xs text-muted-foreground">
          {client.local
            ? 'Adds a quick link to a port running on this computer while this thread stays open.'
            : `Tunnels a port on ${client.name} to 127.0.0.1 on this computer while this thread stays open.`}
        </p>

        {forwards.length > 0 && (
          <ul
            aria-label="Active port forwards"
            className="max-h-[180px] overflow-y-auto rounded-lg border"
          >
            {forwards.map((fwd) => (
              <li
                key={fwd.id}
                className="flex items-center gap-2 border-t py-2 pl-3 pr-1.5 text-xs first:border-t-0"
              >
                <Globe
                  size={14}
                  strokeWidth={1.75}
                  className="shrink-0 text-muted-foreground"
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">
                    {fwd.label || `Port ${fwd.port}`}
                  </span>
                  <span className="truncate font-mono text-[11px] text-muted-foreground">
                    {fwd.localPort !== null
                      ? `${hostOf(client.local && !fwd.remote)}:${fwd.localPort}${fwd.localPort !== fwd.port ? ` → :${fwd.port}` : ''}`
                      : `:${fwd.port}`}
                  </span>
                </span>
                {fwd.localPort !== null && (
                  <>
                    <a
                      href={urlOf(fwd.localPort, client.local && !fwd.remote)}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Open ${fwd.label ?? `port ${fwd.port}`} in browser`}
                      className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-foreground transition-colors hover:bg-accent"
                    >
                      Open
                      <ExternalLink size={12} strokeWidth={1.75} />
                    </a>
                    <IconButton
                      icon={Copy}
                      label={`Copy URL for port ${fwd.port}`}
                      size={14}
                      onClick={() => {
                        const url = urlOf(
                          fwd.localPort!,
                          client.local && !fwd.remote
                        );
                        void navigator.clipboard.writeText(url).then(
                          () => addToast({ message: `Copied ${url}` }),
                          () => {}
                        );
                      }}
                    />
                  </>
                )}
                <IconButton
                  icon={Trash2}
                  label={`Stop forwarding port ${fwd.port}`}
                  size={14}
                  onClick={() =>
                    void attempt(client.call('DELETE', `forwards/${fwd.id}`))
                  }
                />
              </li>
            ))}
          </ul>
        )}

        <Field label="Port">
          <Input
            autoFocus
            inputMode="numeric"
            placeholder="3000"
            value={portText}
            onChange={(e) => {
              setPortText(e.target.value);
              if (problem) setProblem(null);
            }}
          />
        </Field>
        <Field label="Label" help="Optional">
          <Input
            placeholder="Dev server"
            maxLength={60}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </Field>
        {problem && (
          <p role="alert" className="text-xs text-destructive-text">
            {problem}
          </p>
        )}
      </div>
    </Dialog>
  );
}
