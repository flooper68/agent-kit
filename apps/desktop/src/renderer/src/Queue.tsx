import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Item } from '@agent-kit/protocol';
import {
  ArrowUp,
  CircleHelp,
  CirclePause,
  Clock,
  ListEnd,
  MessageSquare,
  Paperclip,
  Pencil,
  X,
  type LucideIcon,
} from 'lucide-react';
import { isOlder, type Client } from './client.ts';
import type { Written } from './drafts.ts';
import { useAttempt } from './hooks.ts';
import { fromSent, type TitleOf } from './mentions.tsx';
import { findEntry, useWorld } from './world.ts';
import { heldBy, type Message } from './messages.ts';
import { IconButton } from './ui.tsx';
import { firstLine } from './words.ts';

/** Who wrote it, when it was not the person. */
function writer(item: Message): [LucideIcon, string?] {
  const { from, held } = item.content;
  if (held) return [CircleHelp, `From ${heldBy(item).name}`];
  switch (from.kind) {
    case 'person':
      return [ListEnd];
    case 'schedule':
      return [Clock, 'Scheduled'];
    case 'restart':
      return [MessageSquare, 'From Agent Kit'];
    default:
      return [MessageSquare, `From ${from.title}`];
  }
}

/** A message as a draft. */
export const writtenOf = (
  { content }: Message,
  client: Client,
  titleOf?: TitleOf
): Written => ({
  ...fromSent(content.text, titleOf),
  attachments: content.attachments,
  from: client.connection.id,
});

/** Messages for the next turns, on top of the composer. */
export function Queue({
  client,
  path,
  messages,
  working,
  closed,
  stands,
  onEdit,
  onUnsure,
  onLeave,
}: {
  client: Client;
  /** Of the thread. */
  path: string;
  messages: Message[];
  working: boolean;
  /** The provider is off: nothing can be sent. */
  closed: boolean;
  /** Nothing starts the first one by itself, or what it waits for. */
  stands: boolean | string;
  onEdit: (written: Written) => void;
  /** The answer to Edit was lost. The message may be out of the queue. */
  onUnsure: (item: Message) => void;
  /** Back to the message that is being written. */
  onLeave: () => void;
}) {
  const attempt = useAttempt();
  const { all } = useWorld();
  const online = client.state === 'online';
  const older = isOlder(client.machine);
  const list = useRef<HTMLUListElement>(null);
  const [chosen, setChosen] = useState(0);
  const at = Math.min(chosen, messages.length - 1);
  const rows = () => [...(list.current?.children ?? [])] as HTMLElement[];

  /** The line that the focus was in is gone: the next one gets it. */
  const followed = useRef<string | null>(null);
  const ids = messages.map((m) => m.id).join();
  useEffect(() => {
    const id = followed.current;
    if (!id || ids.split(',').includes(id)) return;
    followed.current = null;
    if (document.activeElement !== document.body) return;
    const next = rows()[at];
    if (next) next.focus();
    else onLeave();
  }, [ids, at, onLeave]);

  const ask = async <T,>(method: string, item: Item) => {
    followed.current = item.id;
    let answer: T | null = null;
    let unsure = false;
    const done = await attempt(
      client
        .call<T>(method, `${path}/queue/${item.id}`)
        .then((value) => (answer = value))
        .catch((error: Error & { status?: number }) => {
          unsure = !error.status;
          throw error.status === 404
            ? new Error(
                `Update Agent Kit on ${client.name} to change waiting messages.`
              )
            : error;
        })
    );
    if (!done) followed.current = null;
    return { answer: answer as T | null, unsure };
  };
  const edit = async (item: Message) => {
    const { answer, unsure } = await ask<Message>('DELETE', item);
    if (unsure) onUnsure(item);
    if (!answer) return;
    followed.current = null;
    onEdit(
      writtenOf(
        answer,
        client,
        (ref) => findEntry(all, ref, client)?.thread.title
      )
    );
  };

  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    const row = (e.target as Element).closest('li')!;
    const buttons = [...row.querySelectorAll('button')];
    const on = buttons.indexOf(e.target as HTMLButtonElement);
    const lines = rows();
    const to = {
      ArrowUp: lines[at - 1],
      ArrowDown: lines[at + 1],
      ArrowRight: buttons[on + 1],
      ArrowLeft: on > 0 ? buttons[on - 1] : row,
    }[e.key];
    if (e.key === 'Escape') onLeave();
    else if (to) to.focus();
    else if (!e.key.startsWith('Arrow')) return;
    e.preventDefault();
    e.stopPropagation();
  };

  /** More than five lines scroll. */
  const tall =
    messages.reduce((sum, m) => sum + (m.content.held ? 48 : 30), 0) > 150;
  // Still here when it is empty, to give the focus back.
  if (!messages.length) return null;
  return (
    <div className="queue" data-tips-above>
      {older && (
        <p className="flex h-[30px] items-center gap-2 px-3">
          <CirclePause size={13} strokeWidth={1.75} className="shrink-0" />
          <span className="truncate">
            Update Agent Kit on {client.name} to change waiting messages.
          </span>
        </p>
      )}
      {stands && (
        <p className="flex h-[30px] items-center gap-2 px-3">
          <CirclePause size={13} strokeWidth={1.75} className="shrink-0" />
          <span className="truncate">
            {typeof stands === 'string'
              ? stands
              : 'These wait for your next message.'}
          </span>
        </p>
      )}
      <ul
        ref={list}
        aria-label="Queued messages"
        className={tall ? 'h-[165px]' : undefined}
      >
        {messages.map((item, i) => {
          const { text, from, held, attachments } = item.content;
          const [Icon, by] = writer(item);
          const first = firstLine(text);
          const name = first || attachments[0]?.name || 'A message';
          const mine = from.kind === 'person';
          return (
            <li
              key={item.id}
              className="queued"
              data-held={held}
              tabIndex={i === at ? 0 : -1}
              onFocus={() => setChosen(i)}
              onKeyDown={onKey}
            >
              <Icon size={13} strokeWidth={1.75} className="shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  {by && (
                    <span className="max-w-[40%] shrink-0 truncate">{by}</span>
                  )}
                  {!first && attachments[0] && (
                    <Paperclip
                      size={12}
                      strokeWidth={1.75}
                      className="shrink-0"
                    />
                  )}
                  <span
                    className="min-w-0 flex-1 truncate text-foreground"
                    data-tip={text.slice(0, 600) || undefined}
                    data-tip-cut={text.trim() === first || undefined}
                  >
                    {name}
                  </span>
                </div>
                {held && (
                  <p
                    className="truncate text-xs leading-4"
                    data-tip={heldBy(item).why}
                    data-tip-cut
                  >
                    {heldBy(item).why}
                  </p>
                )}
              </div>
              {online && !older && (
                <span className="queued-buttons">
                  {!closed && (!working || mine || held) && (
                    <IconButton
                      icon={ArrowUp}
                      size={15}
                      tabIndex={-1}
                      label={`Send now: ${name}`}
                      tip="Send now"
                      onClick={() => void ask('POST', item)}
                    />
                  )}
                  {!closed && mine && (
                    <IconButton
                      icon={Pencil}
                      size={15}
                      tabIndex={-1}
                      label={`Edit: ${name}`}
                      tip="Edit"
                      onClick={() => void edit(item)}
                    />
                  )}
                  {(mine || held || from.kind === 'schedule') && (
                    <IconButton
                      icon={X}
                      size={15}
                      tabIndex={-1}
                      label={`Remove: ${name}`}
                      tip="Remove"
                      onClick={() => void ask('DELETE', item)}
                    />
                  )}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
