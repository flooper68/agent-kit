import { memo, useMemo, useRef, useState } from 'react';
import type { Item } from '@agent-kit/protocol';
import {
  CopyButton,
  Dialog,
  Message,
  MessageItem,
  MessageList,
  ThinkingIndicator,
} from '@agent-kit/ui';
import type { Client, Timeline as Items } from './client.ts';
import { StoredImage } from './Composer.tsx';
import { useSignal } from './hooks.ts';
import { toBlocks, type Block, type BlockCache } from './messages.ts';

const AGENT = { fallback: 'A' };

function UserMessage({ item, client }: { item: Item; client: Client }) {
  if (item.content.kind !== 'user') return null;
  const { from, text, attachments, steered } = item.content;
  const sender =
    from.kind === 'thread'
      ? `From ${from.title}`
      : from.kind === 'service'
        ? 'From Agent Kit'
        : null;
  return (
    <Message role="user">
      {(sender || steered) && (
        <span className="text-xs text-muted-foreground">
          {[sender, steered && 'steered'].filter(Boolean).join(' · ')}
        </span>
      )}
      {attachments.length > 0 && (
        <div className="flex flex-wrap justify-end gap-2">
          {attachments.map(({ id, name }) => (
            <StoredImage
              key={id}
              client={client}
              id={id}
              name={name}
              className="max-h-60 max-w-xs rounded-lg border"
            />
          ))}
        </div>
      )}
      {text && (
        <Message.Bubble className="whitespace-pre-wrap break-words py-1.5 text-sm">
          {text}
        </Message.Bubble>
      )}
      <Message.Actions className="opacity-0 transition-opacity group-hover:opacity-100">
        <span
          className="text-xs text-muted-foreground"
          title={new Date(item.createdAt).toLocaleString()}
        >
          {new Date(item.createdAt).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          })}
        </span>
        <CopyButton content={text} />
      </Message.Actions>
    </Message>
  );
}

/** A request after it was answered, or after the turn ended without an answer. */
function OldRequest({ item: { content, state } }: { item: Item }) {
  if (content.kind === 'approval') {
    const approved =
      content.answer?.kind === 'approval' && content.answer.approved;
    const word =
      state === 'cancelled'
        ? 'Not answered'
        : approved
          ? 'Approved'
          : 'Declined';
    return (
      <p className="text-xs text-muted-foreground">
        {word}: {content.title}
      </p>
    );
  }
  if (content.kind !== 'question') return null;
  const answers =
    content.answer?.kind === 'question' ? content.answer.answers : {};
  return (
    <dl className="space-y-1 rounded-lg border px-3 py-2 text-sm">
      {content.questions.map(({ question }) => (
        <div key={question}>
          <dt className="text-muted-foreground">{question}</dt>
          <dd>{answers[question] ?? 'Not answered'}</dd>
        </div>
      ))}
    </dl>
  );
}

const BlockView = memo(function BlockView({
  block,
  client,
  streaming,
  onOpenHelper,
}: {
  block: Block;
  client: Client;
  streaming: boolean;
  onOpenHelper: (callId: string) => void;
}) {
  if (block.kind === 'agent')
    return (
      <MessageItem
        message={block.message}
        isLastMessage={streaming}
        isSubmitting={streaming}
        avatar={AGENT}
        enableRegenerate={false}
        onOpenSubAgentDialog={onOpenHelper}
      />
    );
  const { content } = block.item;
  switch (content.kind) {
    case 'user':
      return <UserMessage item={block.item} client={client} />;
    case 'notice':
      return (
        <p className="text-center text-xs text-muted-foreground">
          {content.text}
        </p>
      );
    case 'error':
      return (
        <p
          role="alert"
          className="whitespace-pre-wrap break-words rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {content.text}
        </p>
      );
    default:
      return <OldRequest item={block.item} />;
  }
});

const useBlocks = (items: Items, within?: string) => {
  const version = useSignal(items.changed);
  const cache = useRef<BlockCache>(new Map());
  return useMemo(
    () => toBlocks(items.items.values(), cache.current, within),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the map changes in place
    [items, version, within]
  );
};

/** What a helper agent did inside its tool call. */
function HelperDialog({
  items,
  client,
  callId,
  onOpen,
  onClose,
}: {
  items: Items;
  client: Client;
  callId: string;
  onOpen: (callId: string) => void;
  onClose: () => void;
}) {
  const blocks = useBlocks(items, callId);
  const call = [...items.items.values()].find(
    ({ content }) => content.kind === 'tool' && content.callId === callId
  )?.content;
  const input = call?.kind === 'tool' ? call.input : {};
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content size="viewport">
        <Dialog.Header>
          <Dialog.Title>{String(input.description ?? 'Helper')}</Dialog.Title>
          <Dialog.Description>
            A helper agent inside this thread
          </Dialog.Description>
        </Dialog.Header>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto py-4">
          {typeof input.prompt === 'string' && (
            <p className="whitespace-pre-wrap rounded-lg bg-muted px-3 py-2 text-sm">
              {input.prompt}
            </p>
          )}
          {blocks.map((block) => (
            <BlockView
              key={block.id}
              block={block}
              client={client}
              streaming={false}
              onOpenHelper={onOpen}
            />
          ))}
        </div>
      </Dialog.Content>
    </Dialog>
  );
}

export function Timeline({
  items,
  client,
  working,
  follow,
}: {
  items: Items;
  client: Client;
  working: boolean;
  follow: number;
}) {
  const blocks = useBlocks(items);
  const [atBottom, setAtBottom] = useState(true);
  const [helper, setHelper] = useState<string | null>(null);
  return (
    <>
      <MessageList
        follow={follow}
        showScrollButton={!atBottom}
        onScrollPositionChange={setAtBottom}
      >
        {blocks.map((block, i) => (
          <BlockView
            key={block.id}
            block={block}
            client={client}
            streaming={working && i === blocks.length - 1}
            onOpenHelper={setHelper}
          />
        ))}
        {working && <ThinkingIndicator status="Working" variant="dots" />}
      </MessageList>
      {helper && (
        <HelperDialog
          key={helper}
          items={items}
          client={client}
          callId={helper}
          onOpen={setHelper}
          onClose={() => setHelper(null)}
        />
      )}
    </>
  );
}
