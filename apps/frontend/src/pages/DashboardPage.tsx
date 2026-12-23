import React, { useEffect, useState } from 'react';
import { Mic, MicOff, Sliders, Square, Volume2 } from 'lucide-react';
import { useAuthStore } from '@/stores/useAuthStore';
import { useConversation } from '@/features/conversation/hooks/useConversation';
import { useNovaVoiceAssistant } from '@/features/voice/hooks/useNovaVoiceAssistant';
import { useUniversalCommand } from '@/features/universal-command/hooks/useUniversalCommand';
import { HomeRedPandaCompanion } from '@/features/companion/components/RedPandaCompanionView';
import { useCompanionStore } from '@/features/companion/stores/useCompanionStore';
import ConversationThread from '@/features/conversation/components/ConversationThread';
import ConversationComposer from '@/features/conversation/components/ConversationComposer';
import ConversationHistoryDrawer from '@/features/conversation/components/ConversationHistoryDrawer';
import { SecurityApprovalBanner } from '@/features/dashboard/components/SecurityApprovalBanner';
import ExecutionProgress from '@/features/universal-command/components/ExecutionProgress';
import PermissionPreview from '@/features/universal-command/components/PermissionPreview';
import ExecutionResult from '@/features/universal-command/components/ExecutionResult';
import { VoiceSettings } from '@/features/voice/components/VoiceSettings';
import { cn } from '@/utils/cn';

const SUGGESTED_PROMPTS = [
  'Open https://example.com and summarize the page',
  'Analyze the Nova backend architecture',
  'Schedule a daily browser status check at 09:00',
  'What do you remember about my current workspace?',
];

export const DashboardPage: React.FC = () => {
  const { user } = useAuthStore();
  const [voiceSettingsOpen, setVoiceSettingsOpen] = useState(false);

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

  const {
    currentCommand,
    processCommand,
    approveCurrentCommand,
    cancelCommand,
  } = useUniversalCommand();

  const voiceAssistant = useNovaVoiceAssistant({
    onExecuteCommand: async (cmdText) => {
      await handleSendMessage(cmdText);
    },
    userName: user?.name || 'friend',
  });

  // Sync with Sidebar "New Conversation" and "Recent Conversations" events
  useEffect(() => {
    const onNew = () => {
      createNewConversation();
    };
    const onSelect = (evt: Event) => {
      const id = (evt as CustomEvent<{ id?: string }>).detail?.id;
      if (id) setActiveConversationId(id);
    };
    window.addEventListener('nova:new-conversation', onNew);
    window.addEventListener('nova:select-conversation', onSelect);
    return () => {
      window.removeEventListener('nova:new-conversation', onNew);
      window.removeEventListener('nova:select-conversation', onSelect);
    };
  }, [createNewConversation, setActiveConversationId]);

  const triggerCompanionEvent = useCompanionStore((s) => s.triggerCompanionEvent);
  const setVoiceLevel = useCompanionStore((s) => s.setVoiceLevel);
  const resetToIdle = useCompanionStore((s) => s.resetToIdle);

  // Sync voice assistant state & mic level -> shared 3D Red Panda companion store
  useEffect(() => {
    setVoiceLevel(voiceAssistant.voiceLevel);
  }, [voiceAssistant.voiceLevel, setVoiceLevel]);

  useEffect(() => {
    switch (voiceAssistant.voiceState) {
      case 'LISTENING':
      case 'TRANSCRIBING':
        triggerCompanionEvent({
          source: 'voice',
          state: 'listening',
          text: 'Listening to your voice...',
        });
        break;
      case 'SPEAKING':
        triggerCompanionEvent({
          source: 'voice',
          state: 'speaking',
          text: 'Speaking response...',
        });
        break;
      case 'THINKING':
        triggerCompanionEvent({
          source: 'voice',
          state: 'thinking',
          text: 'Thinking...',
        });
        break;
      case 'ERROR':
        triggerCompanionEvent({
          source: 'voice',
          state: 'error',
          text: voiceAssistant.voiceError || 'Voice error',
          autoResetMs: 3500,
        });
        break;
      case 'INTERRUPTED':
      case 'IDLE':
        resetToIdle('voice');
        break;
    }
  }, [voiceAssistant.voiceState, voiceAssistant.voiceError, triggerCompanionEvent, resetToIdle]);

  // Sync LLM conversation streaming -> thinking / celebration
  useEffect(() => {
    if (isStreaming) {
      triggerCompanionEvent({
        source: 'conversation',
        state: 'thinking',
        text: 'Thinking about your request...',
      });
    } else if (useCompanionStore.getState().activeSource === 'conversation') {
      triggerCompanionEvent({
        source: 'conversation',
        state: 'celebration',
        text: 'Response ready',
        autoResetMs: 1800,
      });
    }
  }, [isStreaming, triggerCompanionEvent]);

  // Sync Skydive-style computer command execution -> working / research / approval / celebration / error
  useEffect(() => {
    if (!currentCommand) return;
    const goalLower = (currentCommand.rawInput || '').toLowerCase();
    switch (currentCommand.executionState) {
      case 'UNDERSTANDING':
      case 'PLANNING':
        triggerCompanionEvent({
          source: 'command',
          state: 'thinking',
          text: 'Planning task...',
        });
        break;
      case 'EXECUTING':
      case 'VERIFYING':
        triggerCompanionEvent({
          source: 'command',
          state:
            goalLower.includes('research') || goalLower.includes('analyze') || goalLower.includes('search')
              ? 'research'
              : 'working',
          text: 'Executing computer task...',
        });
        break;
      case 'AWAITING_APPROVAL':
        triggerCompanionEvent({
          source: 'command',
          state: 'approval_required',
          text: 'Waiting for your approval',
        });
        break;
      case 'COMPLETED':
        triggerCompanionEvent({
          source: 'command',
          state: 'celebration',
          text: 'Task completed!',
          autoResetMs: 2500,
        });
        break;
      case 'FAILED':
        triggerCompanionEvent({
          source: 'command',
          state: 'error',
          text: 'Task failed',
          autoResetMs: 4000,
        });
        break;
      case 'IDLE':
        resetToIdle('command');
        break;
    }
  }, [currentCommand, triggerCompanionEvent, resetToIdle]);

  const messages = activeConversation ? activeConversation.messages : [];
  const isEmpty = messages.length === 0;

  return (
    <div className="flex flex-col h-full min-h-0 max-w-4xl mx-auto px-4 sm:px-6">
      {/* Pending Approvals Banner (only visible when real approvals exist) */}
      <div className="pt-3 shrink-0">
        <SecurityApprovalBanner />
      </div>

      {/* Main Conversational Scroll Area */}
      <div className="flex-1 min-h-0 overflow-y-auto py-4 space-y-6 no-scrollbar">
        {isEmpty ? (
          <div className="flex flex-col items-center justify-center min-h-[55vh] py-4 text-center space-y-5">
            <HomeRedPandaCompanion
              userName={user?.name || 'there'}
              onClick={() => {
                if (voiceAssistant.isSpeaking) {
                  voiceAssistant.stopSpeaking();
                } else {
                  voiceAssistant.speakGreeting();
                }
              }}
            />

            <div className="space-y-2 max-w-xl">
              <h2 className="text-2xl sm:text-3xl font-semibold text-slate-100 tracking-tight">
                How can I help you today?
              </h2>
              <p className="text-sm text-slate-400">
                Ask a question, delegate a browser or desktop task, or manage your schedules.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 w-full max-w-2xl text-left">
              {SUGGESTED_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => void handleSendMessage(prompt)}
                  className="p-3.5 rounded-2xl bg-white/[0.03] hover:bg-white/[0.06] border border-white/[0.08] hover:border-orange-500/40 text-xs text-slate-300 hover:text-slate-100 transition-all text-left cursor-pointer"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Persistent Full-Body 3D Red Panda Companion Stage */}
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4 px-4 py-3 rounded-2xl bg-white/[0.03] border border-white/[0.08]">
              <div className="w-40 h-32 shrink-0 flex items-center justify-center">
                <HomeRedPandaCompanion
                  userName={user?.name || 'there'}
                  compact
                  onClick={() => {
                    if (voiceAssistant.isSpeaking) {
                      voiceAssistant.stopSpeaking();
                    } else {
                      voiceAssistant.speakGreeting();
                    }
                  }}
                />
              </div>
              <div className="flex-1 min-w-0 space-y-1 text-center sm:text-left">
                <div className="text-sm font-semibold text-slate-100 truncate">
                  {activeConversation?.title || 'Conversation'}
                </div>
                <div className="text-xs text-slate-400">
                  {voiceAssistant.isListening
                    ? 'Listening to microphone...'
                    : isStreaming
                      ? 'Nova is thinking & responding...'
                      : 'Local-first 3D Red Panda AI'}
                </div>
              </div>
              <div className="flex items-center space-x-2 shrink-0">
                <button
                  type="button"
                  onClick={createNewConversation}
                  className="px-3 py-1.5 rounded-lg bg-orange-500/15 hover:bg-orange-500/25 text-orange-200 text-xs cursor-pointer"
                >
                  New Chat
                </button>
                <button
                  type="button"
                  onClick={() => setIsHistoryOpen(true)}
                  className="px-2.5 py-1.5 rounded-lg text-xs text-slate-300 hover:text-slate-100 hover:bg-white/[0.06] cursor-pointer"
                >
                  History
                </button>
              </div>
            </div>

            <ConversationThread
              messages={messages}
              onSelectPrompt={(p) => void handleSendMessage(p)}
              onRegenerateMessage={(msgId) => void handleRegenerate(msgId)}
              onApproveAction={(msgId, appId) => void handleApproveAction(msgId, appId)}
              onRejectAction={(msgId, appId) => void handleRejectAction(msgId, appId)}
            />
          </div>
        )}

        {/* Active Skydive-style Computer Execution Progress (when triggered) */}
        {currentCommand && currentCommand.executionState !== 'IDLE' && (
          <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/[0.08] space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-300">Computer Action Progress</span>
              <button
                type="button"
                onClick={cancelCommand}
                className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-xs flex items-center space-x-1 cursor-pointer"
              >
                <Square className="w-3 h-3" />
                <span>Stop</span>
              </button>
            </div>
            <ExecutionProgress state={currentCommand.executionState} />
            {currentCommand.permission && currentCommand.executionState === 'AWAITING_APPROVAL' && (
              <PermissionPreview
                permission={currentCommand.permission}
                onApprove={approveCurrentCommand}
              />
            )}
            {currentCommand.result && <ExecutionResult result={currentCommand.result} />}
          </div>
        )}
      </div>

      {/* Bottom Voice + Text Composer */}
      <div className="pb-4 pt-2 shrink-0 space-y-2">
        {/* Voice Controls Bar */}
        <div className="flex items-center justify-between px-1 text-xs text-slate-400">
          <div className="flex items-center space-x-2">
            <button
              type="button"
              onClick={voiceAssistant.toggleVoice}
              className={cn(
                'px-3 py-1.5 rounded-full border text-xs flex items-center space-x-1.5 transition-colors cursor-pointer',
                voiceAssistant.isListening
                  ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
                  : 'bg-white/[0.04] border-white/[0.08] text-slate-300 hover:bg-white/[0.08]'
              )}
            >
              {voiceAssistant.isListening ? (
                <Mic className="w-3.5 h-3.5 text-cyan-300" />
              ) : (
                <MicOff className="w-3.5 h-3.5" />
              )}
              <span>{voiceAssistant.isListening ? 'Listening' : 'Voice Input'}</span>
            </button>

            {voiceAssistant.isSpeaking && (
              <button
                type="button"
                onClick={voiceAssistant.stopSpeaking}
                className="px-2.5 py-1.5 rounded-full bg-orange-500/15 border border-orange-500/40 text-orange-200 text-xs flex items-center space-x-1 cursor-pointer"
              >
                <Volume2 className="w-3.5 h-3.5" />
                <span>Stop Speaking</span>
              </button>
            )}

            {voiceAssistant.transcript && (
              <span className="text-[11px] text-slate-400 truncate max-w-xs">
                &ldquo;{voiceAssistant.transcript}&rdquo;
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => setVoiceSettingsOpen(true)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.06] cursor-pointer"
            title="Voice Settings"
            aria-label="Voice Settings"
          >
            <Sliders className="w-3.5 h-3.5" />
          </button>
        </div>

        <ConversationComposer
          className="static"
          onSendMessage={(p, atts) => {
            if (p.trim().toLowerCase().startsWith('/run ')) {
              void processCommand(p.trim().slice(5), 'TEXT', atts ? { files: atts } : undefined);
            } else {
              void handleSendMessage(p, atts);
            }
          }}
          isStreaming={isStreaming}
          onStopStreaming={handleStopStreaming}
        />
      </div>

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

      {voiceSettingsOpen && (
        <VoiceSettings
          isOpen={voiceSettingsOpen}
          onClose={() => setVoiceSettingsOpen(false)}
          settings={voiceAssistant.voiceSettings}
          onUpdateSettings={voiceAssistant.updateVoiceSettings}
          activeVoiceInfo={voiceAssistant.activeVoiceInfo}
        />
      )}
    </div>
  );
};

export default DashboardPage;
