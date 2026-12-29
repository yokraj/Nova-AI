import React from 'react';
import { useConversation } from '../hooks/useConversation';
import ConversationThread from './ConversationThread';
import ConversationComposer from './ConversationComposer';
import ConversationHistoryDrawer from './ConversationHistoryDrawer';

export const ConversationWorkspace: React.FC = () => {
  const {
    conversations,
    activeConversationId,
    activeConversation,
    isStreaming,
    isHistoryOpen,
    setIsHistoryOpen,
    createNewConversation,
    deleteConversation,
    renameConversation,
    setActiveConversationId,
    handleSendMessage,
    handleStopStreaming,
    handleRegenerate,
    handleApproveAction,
    handleRejectAction,
  } = useConversation();

  return (
    <div className="flex flex-col h-full w-full bg-[#212121] relative overflow-hidden">
      {/* Scrollable Centered Thread */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 pt-4 pb-6">
        <div className="w-full max-w-3xl mx-auto">
          <ConversationThread
            messages={activeConversation ? activeConversation.messages : []}
            onSelectPrompt={(p) => handleSendMessage(p)}
            onRegenerateMessage={(msgId) => handleRegenerate(msgId)}
            onApproveAction={(msgId, appId) => handleApproveAction(msgId, appId)}
            onRejectAction={(msgId, appId) => handleRejectAction(msgId, appId)}
          />
        </div>
      </div>

      {/* Fixed Bottom Centered Composer */}
      <div className="px-4 sm:px-6 pb-4 pt-2 bg-gradient-to-t from-[#212121] via-[#212121] to-transparent shrink-0">
        <div className="w-full max-w-3xl mx-auto">
          <ConversationComposer
            onSendMessage={(p, atts) => handleSendMessage(p, atts)}
            isStreaming={isStreaming}
            onStopStreaming={handleStopStreaming}
          />
        </div>
      </div>

      {/* Slide-Over History Drawer (retained for quick rename/delete management) */}
      <ConversationHistoryDrawer
        isOpen={isHistoryOpen}
        onClose={() => setIsHistoryOpen(false)}
        conversations={conversations}
        activeId={activeConversationId}
        onSelectConversation={(id) => setActiveConversationId(id)}
        onNewChat={createNewConversation}
        onDeleteConversation={deleteConversation}
        onRenameConversation={renameConversation}
      />
    </div>
  );
};

export default ConversationWorkspace;
