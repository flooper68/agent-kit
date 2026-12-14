import { useCallback, useEffect, useState } from 'react';
import type {
  Command,
  Item,
  RequestAnswer,
  SendMessage,
  Thread,
} from '@agent-kit/protocol';
import {
  ApprovalPanel,
  ContextIndicator,
  QuestionCard,
  useToast,
} from '@agent-kit/ui';
import type { Client } from './client.ts';
import { Composer } from './Composer.tsx';
import { useSignal } from './hooks.ts';
import { folderName } from './NewThread.tsx';
import { Pickers } from './Pickers.tsx';
import { ThreadMenu } from './ThreadMenu.tsx';
import { Timeline } from './Timeline.tsx';

function Request({
  item,
  onAnswer,
}: {
  item: Item;
  onAnswer: (answer: RequestAnswer) => Promise<void>;
}) {
  const [sending, setSending] = useState(false);
  const answer = (reply: RequestAnswer) => {
    setSending(true);
    void onAnswer(reply).finally(() => setSending(false));
  };
  const { content } = item;
  if (content.kind === 'question')
    return (
      <QuestionCard
        questions={content.questions}
        isLoading={sending}
        onAnswer={(answers) => answer({ kind: 'question', answers })}
      />
    );
  if (content.kind !== 'approval') return null;
  return (
    <ApprovalPanel
      title={content.title}
      tool={content.tool}
      input={content.input}
      reason={content.reason}
      denyLabel="Decline"
      isLoading={sending}
      onApprove={() => answer({ kind: 'approval', approved: true })}
      onDeny={() => answer({ kind: 'approval', approved: false })}
    />
  );
}

export function ThreadView({
  client,
  thread,
  header,
}: {
  client: Client;
  thread: Thread;
  /** Space for the sidebar button when the sidebar is hidden. */
  header: React.ReactNode;
}) {
  const { addToast } = useToast();
  const items = client.timeline(thread.id);
  useSignal(items.changed);
  const [follow, setFollow] = useState(0);
  const [commands, setCommands] = useState<Command[]>([]);
  const path = `threads/${thread.id}`;
  const working = thread.status === 'working' || thread.status === 'needs_you';

  const online = client.state === 'online';
  useEffect(() => {
    if (online)
      client
        .call<Command[]>('GET', `${path}/commands`)
        .then(setCommands, () => {});
  }, [client, path, online, working]);

  const attempt = useCallback(
    async (action: Promise<unknown>) => {
      try {
        await action;
      } catch (error) {
        addToast({ message: (error as Error).message, variant: 'error' });
      }
    },
    [addToast]
  );
  const send = async (message: SendMessage) => {
    await client.call('POST', `${path}/messages`, message);
    setFollow((n) => n + 1);
  };

  const all = [...items.items.values()].sort((a, b) => a.order - b.order);
  const open = all.filter(
    ({ state, content: { kind } }) =>
      state === 'open' && (kind === 'approval' || kind === 'question')
  );
  const queued = all.filter(({ state }) => state === 'queued');
  const { usage, limit } = thread;

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <header className="drag flex h-12 shrink-0 items-center gap-3 border-b px-3">
        {header}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-medium">{thread.title}</h1>
          <p
            className="truncate text-xs text-muted-foreground"
            title={thread.folder}
          >
            {thread.ownFolder ? 'No folder' : folderName(thread.folder)}
          </p>
        </div>
        {usage && (
          <ContextIndicator
            usage={{ ...usage, percentage: (usage.used / usage.total) * 100 }}
          />
        )}
        <ThreadMenu client={client} thread={thread} conversation />
      </header>
      <Timeline
        items={items}
        client={client}
        working={thread.status === 'working'}
        follow={follow}
      />
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pb-4">
        {limit && (
          <p
            role="status"
            className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm"
          >
            {limit.text}
            {limit.resetsAt &&
              ` Resets ${new Date(limit.resetsAt).toLocaleString([], {
                weekday: 'short',
                hour: '2-digit',
                minute: '2-digit',
              })}.`}
          </p>
        )}
        {open.map((item) => (
          <Request
            key={item.id}
            item={item}
            onAnswer={(answer) =>
              attempt(
                client.call('POST', `${path}/requests/${item.id}`, answer)
              )
            }
          />
        ))}
        {queued.map(
          ({ id, content }) =>
            content.kind === 'user' && (
              <p
                key={id}
                className="truncate rounded-lg border border-dashed px-3 py-1.5 text-sm text-muted-foreground"
              >
                Queued: {content.text || 'an image'}
              </p>
            )
        )}
        <Composer
          client={client}
          draftKey={`${client.connection.id}/${thread.id}`}
          commands={commands}
          working={working}
          placeholder={
            working ? 'Queue a message, or steer with ⌘↩' : 'Write a message'
          }
          onSend={send}
          onStop={() => void attempt(client.call('POST', `${path}/stop`))}
        >
          <Pickers
            agent={client.machine?.agents.find((a) => a.kind === thread.agent)}
            value={thread}
            onChange={(change) =>
              void attempt(client.call('PATCH', path, change))
            }
          />
        </Composer>
      </div>
    </section>
  );
}
