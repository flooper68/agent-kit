import { memo } from 'react';
import type { TaskMessage, TextPart, AgentType } from '../../../types/chat';
import { Message } from '../Core/Message';
import { CopyButton, RegenerateButton } from '../Controls';
import { MessageContent } from './MessageContent';
import type { RenderSubAgentCardProps } from './types';

interface MessageItemProps {
  message: TaskMessage;
  isLastMessage: boolean;
  isSubmitting: boolean;
  avatar: { src?: string; fallback: string; name?: string };
  enableRegenerate: boolean;
  onRegenerate?: (messageId: string) => void;
  onOpenSubAgentDialog?: (sessionId: string) => void;
  renderSubAgentCard?: (props: RenderSubAgentCardProps) => React.ReactNode;
  /** Available agents for looking up full names from agent IDs */
  agents?: AgentType[];
}

/**
 * Get text content from a message for copying
 */
function getTextContent(message: TaskMessage): string {
  return message.parts
    .filter((p): p is TextPart => p.type === 'text')
    .map((p) => p.content)
    .join('\n');
}

/**
 * Format timestamp for display
 */
function formatTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * Format full timestamp for tooltip
 */
function formatFullTimestamp(date: Date): string {
  return date.toLocaleString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * Memoized component for rendering a complete message
 * Re-renders only when the message object changes
 */
export const MessageItem = memo(function MessageItem({
  message,
  isLastMessage,
  isSubmitting,
  avatar,
  enableRegenerate,
  onRegenerate,
  onOpenSubAgentDialog,
  renderSubAgentCard,
  agents,
}: MessageItemProps) {
  const isUser = message.role === 'user';
  // Hide actions for the last assistant message while streaming
  const hideActions = !isUser && isLastMessage && isSubmitting;

  const tooltipName = isUser
    ? (avatar.name ?? 'You')
    : (avatar.name ?? 'Assistant');

  return (
    <Message role={message.role}>
      {isUser && (
        <Message.Avatar
          src={avatar.src}
          fallback={avatar.fallback}
          className="h-6 w-6"
          tooltip={tooltipName}
        />
      )}
      <Message.Bubble>
        <MessageContent
          message={message}
          onOpenSubAgentDialog={onOpenSubAgentDialog}
          renderSubAgentCard={renderSubAgentCard}
          agents={agents}
        />
      </Message.Bubble>
      {!hideActions && (
        <Message.Actions>
          {isUser && (
            <span
              className="text-sm text-muted-foreground cursor-default opacity-0 group-hover:opacity-100 transition-opacity"
              title={formatFullTimestamp(message.createdAt)}
            >
              {formatTime(message.createdAt)}
            </span>
          )}
          <CopyButton content={getTextContent(message)} />
          {!isUser && enableRegenerate && onRegenerate && (
            <RegenerateButton onRegenerate={() => onRegenerate(message.id)} />
          )}
          {!isUser && (
            <span
              className="text-sm text-muted-foreground cursor-default opacity-0 group-hover:opacity-100 transition-opacity"
              title={formatFullTimestamp(message.createdAt)}
            >
              {formatTime(message.createdAt)}
            </span>
          )}
        </Message.Actions>
      )}
    </Message>
  );
});

MessageItem.displayName = 'MessageItem';

/**
 * Props for MessageListItem - wrapper that handles placeholder messages
 */
interface MessageListItemProps {
  message: TaskMessage;
  index: number;
  messagesLength: number;
  isSubmitting: boolean;
  avatar: { src?: string; fallback: string; name?: string };
  enableRegenerate: boolean;
  onRegenerate?: (messageId: string) => void;
  onOpenSubAgentDialog?: (sessionId: string) => void;
  renderSubAgentCard?: (props: RenderSubAgentCardProps) => React.ReactNode;
  /** Available agents for looking up full names from agent IDs */
  agents?: AgentType[];
}

/**
 * Memoized wrapper component for message list rendering
 * Handles placeholder messages and delegates to MessageItem
 */
export const MessageListItem = memo(function MessageListItem({
  message,
  index,
  messagesLength,
  isSubmitting,
  avatar,
  enableRegenerate,
  onRegenerate,
  onOpenSubAgentDialog,
  renderSubAgentCard,
  agents,
}: MessageListItemProps) {
  // Check if this is a placeholder (assistant with no parts)
  if (message.role === 'assistant' && message.parts.length === 0) {
    // Render invisible placeholder with min-height for scroll target.
    // 60px ensures the placeholder is tall enough to trigger scrollIntoView
    // positioning correctly, matching approximate height of a minimal message.
    return <div className="min-h-[60px]" />;
  }

  return (
    <MessageItem
      message={message}
      isLastMessage={index === messagesLength - 1}
      isSubmitting={isSubmitting}
      avatar={avatar}
      enableRegenerate={enableRegenerate}
      onRegenerate={onRegenerate}
      onOpenSubAgentDialog={onOpenSubAgentDialog}
      renderSubAgentCard={renderSubAgentCard}
      agents={agents}
    />
  );
});

MessageListItem.displayName = 'MessageListItem';
