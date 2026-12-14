import { CircleAlert, CircleHelp } from 'lucide-react';
import { useNow, useSignal } from './hooks.ts';
import { isKind } from './messages.ts';
import { requestTitle, toolDetails } from './tools.ts';
import { agentName, ago, firstLine, threadFolder } from './words.ts';
import { findEntry, useWorld, waitingForYou, type Entry } from './world.ts';

function Waiting({ entry, now }: { entry: Entry; now: number }) {
  const { client, thread } = entry;
  const { all, open } = useWorld();
  const items = client.timeline(thread.id);
  useSignal(items.changed);
  const request = [...items.items.values()].find(
    (i) =>
      i.state === 'open' && (isKind(i, 'approval') || isKind(i, 'question'))
  );
  const parent = thread.parent && findEntry(all, thread.parent, client);
  const detail = isKind(request, 'approval')
    ? toolDetails(request.content.tool, request.content.input, thread.folder)[0]
    : undefined;
  const failed = thread.status === 'failed';
  return (
    <button
      type="button"
      className="group block w-full px-3.5 text-left hover:bg-muted/50"
      onClick={() => open(entry.key)}
    >
      <span className="flex items-start gap-3 border-t py-3 group-first:border-t-0">
        {failed ? (
          <CircleAlert
            size={16}
            strokeWidth={1.75}
            aria-label="Failed"
            className="mt-px text-destructive-text"
          />
        ) : (
          <CircleHelp
            size={16}
            strokeWidth={1.75}
            className="mt-px text-warning-text"
          />
        )}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate font-medium">{thread.title}</span>
          <span className="truncate">
            {isKind(request, 'approval') ? (
              <>
                {requestTitle(request.content, thread.folder)}{' '}
                {detail?.title === 'Input' && (
                  <code>{firstLine(detail.text)}</code>
                )}
              </>
            ) : isKind(request, 'question') ? (
              request.content.questions[0]?.question
            ) : (
              thread.statusReason
            )}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {[
              threadFolder(thread),
              agentName(thread.agent),
              client.name,
              parent && `started by ${parent.thread.title}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </span>
        <span className="shrink-0 pt-px text-xs text-muted-foreground">
          {ago(thread.updatedAt, now)}
        </span>
      </span>
    </button>
  );
}

/** Everything that waits for an answer, on all machines. */
export function NeedsYou() {
  const { all } = useWorld();
  const now = useNow(true, 20_000);
  const waiting = waitingForYou(all).sort(
    (a, b) => a.thread.updatedAt - b.thread.updatedAt
  );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="column pb-8 pt-5">
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Needs you</h1>
        <p className="mb-4 mt-0.5 text-muted-foreground">
          {waiting.length ? 'Waiting longest first' : 'Nothing waits for you.'}
        </p>
        {waiting.length > 0 && (
          <div className="card overflow-hidden">
            {waiting.map((entry) => (
              <Waiting key={entry.key} entry={entry} now={now} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
