import { useEffect, useState } from 'react';
import { fold, type Found, type Search as Answer } from '@agent-kit/protocol';
import { MessageSquareText, Search as Glass } from 'lucide-react';
import type { Client } from './client.ts';
import { useNow } from './hooks.ts';
import { Input } from './ui.tsx';
import { agentName, ago, count, listOf, threadFolder } from './words.ts';
import { keyOf, useWorld, type Entry } from './world.ts';

interface Hit {
  entry: Entry;
  /** The latest message with the words. Missing when only the title has them. */
  found?: Found;
}

/** The words where they stand in the text, capitals and accents aside. */
function Marked({ text, words }: { text: string; words: string }) {
  const at = fold(text).indexOf(words);
  if (at < 0) return <>{text}</>;
  const end = at + words.length;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, end)}</mark>
      {text.slice(end)}
    </>
  );
}

/** All threads on all machines that can be reached. */
export function Search({
  clients,
  query,
  onQuery,
}: {
  clients: Client[];
  query: string;
  onQuery: (query: string) => void;
}) {
  const { all, open } = useWorld();
  const now = useNow(true, 20_000);
  const words = fold(query.trim());
  const [found, setFound] = useState(new Map<string, Found>());
  const [state, setState] = useState<'ready' | 'busy'>('ready');
  const [more, setMore] = useState(false);
  const [silent, setSilent] = useState<string[]>([]);
  const online = clients.filter((c) => c.state === 'online');
  const where = online.map((c) => c.connection.id).join();

  useEffect(() => {
    if (!words) return setFound(new Map());
    let current = true;
    setState('busy');
    const timer = setTimeout(() => {
      const path = `search?q=${encodeURIComponent(words)}`;
      void Promise.allSettled(
        online.map(async (client) => {
          const answer = await client.call<Answer>(
            'GET',
            path,
            undefined,
            10_000
          );
          return {
            more: Boolean(answer.more),
            found: answer.found.map(
              (f) => [keyOf(client, { id: f.threadId }), f] as const
            ),
          };
        })
      ).then((answers) => {
        if (!current) return;
        setFound(
          new Map(
            answers.flatMap((a) =>
              a.status === 'fulfilled' ? a.value.found : []
            )
          )
        );
        setMore(answers.some((a) => a.status === 'fulfilled' && a.value.more));
        setSilent(
          online
            .filter((_, i) => answers[i]!.status === 'rejected')
            .map((c) => c.name)
        );
        setState('ready');
      });
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- again when a machine comes back
  }, [words, where]);

  const hits = words
    ? all
        .flatMap((entry): Hit[] => {
          const hit = found.get(entry.key);
          const titled = fold(entry.thread.title).includes(words);
          return hit || titled ? [{ entry, found: hit }] : [];
        })
        .sort(
          (a, b) =>
            (b.found?.createdAt ?? b.entry.thread.updatedAt) -
            (a.found?.createdAt ?? a.entry.thread.updatedAt)
        )
    : [];
  const away = [
    ...clients.filter((c) => c.state !== 'online').map((c) => c.name),
    ...silent,
  ];

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="column pb-8 pt-5">
        <h1 className="sr-only">Search</h1>
        <div className="relative">
          <Glass
            size={16}
            strokeWidth={1.75}
            className="absolute left-3 top-[11px] text-muted-foreground"
          />
          <Input
            autoFocus
            type="search"
            aria-label="Search"
            placeholder="Search titles and messages"
            className="h-[38px] rounded-[10px] pl-9"
            value={query}
            onFocus={(e) => e.target.select()}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && hits[0])
                open(hits[0].entry.key, hits[0].found?.itemId);
            }}
          />
        </div>
        <p role="status" className="mb-2 mt-3 text-xs text-muted-foreground">
          {[
            words &&
              (hits.length
                ? more
                  ? `The latest ${hits.length} threads, there are more`
                  : count(hits.length, 'thread')
                : state === 'busy'
                  ? 'Searching…'
                  : 'Nothing found'),
            words && away.length > 0 && `not searched: ${listOf(away)}`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {hits.length > 0 && (
          <div className="card overflow-hidden">
            {hits.map(({ entry, found: hit }) => {
              const { client, thread } = entry;
              return (
                <button
                  key={entry.key}
                  type="button"
                  className="group block w-full px-3.5 text-left hover:bg-muted/50 focus-visible:bg-muted/50"
                  onClick={() => open(entry.key, hit?.itemId)}
                >
                  <span className="flex items-start gap-3 border-t py-3 group-first:border-t-0">
                    <MessageSquareText
                      size={16}
                      strokeWidth={1.75}
                      className="mt-px shrink-0 text-muted-foreground"
                    />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate font-medium">
                        <Marked text={thread.title} words={words} />
                      </span>
                      {hit && (
                        <span className="line-clamp-2 [overflow-wrap:anywhere]">
                          <Marked text={hit.text} words={words} />
                        </span>
                      )}
                      <span className="truncate text-xs text-muted-foreground">
                        {[
                          threadFolder(thread),
                          agentName(thread.agent),
                          clients.length > 1 && client.name,
                          thread.archived && 'settled',
                          hit && hit.count > 1 && `${hit.count} messages`,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                    <span className="shrink-0 pt-px text-xs text-muted-foreground">
                      {ago(hit?.createdAt ?? thread.updatedAt, now)}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
