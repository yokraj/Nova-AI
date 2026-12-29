import React, { useEffect, useRef } from 'react';
import { ConversationMessage } from '../types/message';
import UserMessage from './UserMessage';
import NovaMessage from './NovaMessage';
import ConversationEmptyState from './ConversationEmptyState';

interface ConversationThreadProps {
  messages: ConversationMessage[];
  onSelectPrompt: (prompt: string) => void;
  onRegenerateMessage: (msgId: string) => void;
  onApproveAction: (msgId: string, approvalId: string) => void;
  onRejectAction: (msgId: string, approvalId: string) => void;
}

export const ConversationThread: React.FC<ConversationThreadProps> = ({
  messages,
  onSelectPrompt,
  onRegenerateMessage,
  onApproveAction,
  onRejectAction,
}) => {
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, messages[messages.length - 1]?.content]);

  if (messages.length === 0) {
    return <ConversationEmptyState onSelectPrompt={onSelectPrompt} />;
  }

  return (
    <div className="pb-4">
      {messages.map((msg) =>
        msg.role === 'user' ? (
          <UserMessage key={msg.id} message={msg} />
        ) : (
          <NovaMessage
            key={msg.id}
            message={msg}
            onRegenerate={() => onRegenerateMessage(msg.id)}
            onApproveAction={(approvalId) => onApproveAction(msg.id, approvalId)}
            onRejectAction={(approvalId) => onRejectAction(msg.id, approvalId)}
          />
        )
      )}
      <div ref={bottomRef} />
    </div>
  );
};

export default ConversationThread;
