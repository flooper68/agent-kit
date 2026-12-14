import { memo } from 'react';
import type { TaskMessage, AgentType } from '../../../types/chat';
import { MessagePartItem } from './MessagePartItem';
import type { RenderSubAgentCardProps } from './types';

interface MessageContentProps {
  message: TaskMessage;
  onOpenSubAgentDialog?: (sessionId: string) => void;
  renderSubAgentCard?: (props: RenderSubAgentCardProps) => React.ReactNode;
  /** Available agents for looking up full names from agent IDs */
  agents?: AgentType[];
}

/**
 * Memoized component for rendering message content (all parts)
 * Re-renders only when the message object changes
 */
export const MessageContent = memo(function MessageContent({
  message,
  onOpenSubAgentDialog,
  renderSubAgentCard,
  agents,
}: MessageContentProps) {
  return (
    <div className="space-y-2 w-full">
      {message.parts.map((part) => (
        <MessagePartItem
          key={part.id}
          part={part}
          message={message}
          onOpenSubAgentDialog={onOpenSubAgentDialog}
          renderSubAgentCard={renderSubAgentCard}
          agents={agents}
        />
      ))}
    </div>
  );
});

MessageContent.displayName = 'MessageContent';
