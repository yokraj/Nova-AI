import { useRef } from 'react';
import { APP_CONFIG } from '@/config/app.config';
import { useConversationState } from './useConversationState';
import { ConversationMessage, AttachmentFile } from '../types/message';
import { executeRealStreamingResponse } from '../services/realConversationEngine';

export function useConversation() {
  const convState = useConversationState();
  const abortControllerRef = useRef<AbortController | null>(null);

  const handleSendMessage = (prompt: string, attachments?: AttachmentFile[]) => {
    if (!prompt.trim() || !convState.activeConversationId) return;

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const abortController = new AbortController();
    abortControllerRef.current = abortController;

    const userMsg: ConversationMessage = {
      id: `msg_user_${Date.now()}`,
      role: 'user',
      content: prompt,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      status: 'complete',
      attachments,
    };

    const assistantMsgId = `msg_nova_${Date.now()}`;
    const initialAssistantMsg: ConversationMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      status: 'thinking',
      thinkingStage: 'UNDERSTANDING',
    };

    // Update conversation with user message and initial thinking assistant message
    convState.setConversations((prev) =>
      prev.map((c) => {
        if (c.id === convState.activeConversationId) {
          const updatedMessages = [...c.messages, userMsg, initialAssistantMsg];
          const newTitle = c.messages.length === 0 ? prompt.substring(0, 35) + '...' : c.title;
          return {
            ...c,
            title: newTitle,
            messageCount: updatedMessages.length,
            messages: updatedMessages,
          };
        }
        return c;
      })
    );

    convState.setIsStreaming(true);
    convState.setCurrentThinkingStage('UNDERSTANDING');

    // Extract prior turns for multi-turn conversational context
    const currentConv = convState.conversations.find((c) => c.id === convState.activeConversationId);
    const priorTurns = (currentConv?.messages || [])
      .filter((m) => m.content && m.status === 'complete')
      .map((m) => ({ role: m.role, content: m.content }));

    // Run real streaming response from backend / Ollama
    executeRealStreamingResponse(
      prompt,
      (update) => {
        convState.setCurrentThinkingStage(update.thinkingStage || null);

        convState.setConversations((prev) =>
          prev.map((c) => {
            if (c.id === convState.activeConversationId) {
              return {
                ...c,
                messages: c.messages.map((m) => {
                  if (m.id === assistantMsgId) {
                    return {
                      ...m,
                      status: update.isComplete ? 'complete' : 'streaming',
                      thinkingStage: update.thinkingStage,
                      blocks: update.blocks || m.blocks,
                      content:
                        update.blocks && update.blocks[0]?.content
                          ? update.blocks[0].content
                          : update.streamingContent || m.content,
                    };
                  }
                  return m;
                }),
              };
            }
            return c;
          })
        );

        if (update.isComplete) {
          convState.setIsStreaming(false);
          convState.setCurrentThinkingStage(null);
        }
      },
      abortController.signal,
      priorTurns,
      convState.activeConversationId
    );
  };

  const handleStopStreaming = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    convState.setIsStreaming(false);
    convState.setCurrentThinkingStage(null);
  };

  const handleRegenerate = (msgId: string) => {
    if (!convState.activeConversation) return;
    const msg = convState.activeConversation.messages.find((m) => m.id === msgId);
    if (msg) {
      handleSendMessage(msg.content);
    }
  };

  const updateApprovalBlockStatus = (
    msgId: string,
    approvalId: string,
    status: 'approved' | 'executing' | 'executed' | 'failed' | 'rejected'
  ) => {
    convState.setConversations((prev) =>
      prev.map((c) => {
        if (c.id === convState.activeConversationId) {
          return {
            ...c,
            messages: c.messages.map((m) => {
              if (m.id === msgId && m.blocks) {
                return {
                  ...m,
                  blocks: m.blocks.map((b) => {
                    if (b.type === 'approval' && b.approvalData && b.approvalData.id === approvalId) {
                      return {
                        ...b,
                        approvalData: {
                          ...b.approvalData,
                          status,
                        },
                      };
                    }
                    return b;
                  }),
                };
              }
              return m;
            }),
          };
        }
        return c;
      })
    );
  };

  const formatNativeResultMarkdown = (nativeResult: {
    status?: string;
    message?: string;
    resultData?: Record<string, unknown>;
    durationSeconds?: number;
  }): string => {
    const rd = nativeResult.resultData || {};
    const lines: string[] = [];
    if (rd.hostname) lines.push(`- **Hostname:** \`${String(rd.hostname)}\``);
    if (rd.cpuModel) lines.push(`- **CPU:** ${String(rd.cpuModel).trim()}${rd.cpuCores ? ` (${String(rd.cpuCores)} cores)` : ''}`);
    if (rd.totalMemoryBytes || rd.usedMemoryPercent !== undefined) {
      const totalGb = rd.totalMemoryBytes ? `${(Number(rd.totalMemoryBytes) / 1024 ** 3).toFixed(1)} GB` : '';
      lines.push(`- **RAM:** ${totalGb}${rd.usedMemoryPercent !== undefined ? ` (${String(rd.usedMemoryPercent)}% used)` : ''}`);
    }
    if (rd.targetPath || rd.processId) {
      const target = rd.targetPath ? `\`${String(rd.targetPath)}\`` : 'application';
      const pid = rd.processId ? ` (PID \`${String(rd.processId)}\`)` : '';
      const dur = typeof nativeResult.durationSeconds === 'number' ? ` in ${Math.round(nativeResult.durationSeconds * 1000)} ms` : '';
      return `Verified Windows launch: ${target}${pid} is running${dur}.`;
    }
    if (Array.isArray(rd.processDetails)) {
      lines.push(`- **Processes:** ${rd.processDetails.length} captured (sample: ${rd.processDetails.slice(0, 5).map((p: any) => `${p.name} (${p.pid})`).join(', ')})`);
    }
    if (lines.length > 0) {
      const dur = typeof nativeResult.durationSeconds === 'number' ? ` (${Math.round(nativeResult.durationSeconds * 1000)} ms)` : '';
      return `Verified Windows system telemetry${dur}:\n\n${lines.join('\n')}`;
    }
    return nativeResult.message || 'Approved action completed.';
  };

  const appendSingleResultBlock = (msgId: string, blockId: string, text: string) => {
    convState.setConversations((prev) =>
      prev.map((c) => {
        if (c.id !== convState.activeConversationId) return c;
        return {
          ...c,
          messages: c.messages.map((m) => {
            if (m.id !== msgId) return m;
            const existing = m.blocks || [];
            if (existing.some((b) => b.id === blockId)) return m;
            return {
              ...m,
              content: text,
              blocks: [...existing, { id: blockId, type: 'markdown', content: text }],
            };
          }),
        };
      })
    );
  };

  const handleApproveAction = async (msgId: string, approvalId: string) => {
    if (!approvalId) return;
    if (typeof window !== 'undefined' && window.novaDesktop?.respondInferenceApproval) {
      updateApprovalBlockStatus(msgId, approvalId, 'executing');
      const ipcRes = await window.novaDesktop.respondInferenceApproval(approvalId, 'approve');
      if (ipcRes.ok && ipcRes.nativeResult?.status === 'COMPLETED') {
        updateApprovalBlockStatus(msgId, approvalId, 'executed');
        appendSingleResultBlock(
          msgId,
          `b-res-${approvalId}`,
          formatNativeResultMarkdown(ipcRes.nativeResult)
        );
      } else if (ipcRes.ok) {
        updateApprovalBlockStatus(msgId, approvalId, 'approved');
        appendSingleResultBlock(
          msgId,
          `b-res-${approvalId}`,
          'Action was approved by owner, but no desktop executor was matched for this tool type.'
        );
      } else {
        updateApprovalBlockStatus(msgId, approvalId, 'failed');
        appendSingleResultBlock(
          msgId,
          `b-err-${approvalId}`,
          `Approved action could not be completed (${ipcRes.error || 'ERROR'}). No result was fabricated.`
        );
      }
      return;
    }
    const token = typeof localStorage !== 'undefined' ? localStorage.getItem('nova_auth_token') : null;
    if (!token) return;
    try {
      const res = await fetch(
        `${APP_CONFIG.apiBaseUrl}/inference/approvals/${encodeURIComponent(approvalId)}/approve`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
        }
      );
      if (!res.ok) return;
      const data = await res.json().catch(() => ({}));
      updateApprovalBlockStatus(msgId, approvalId, 'approved');
      if (typeof window !== 'undefined' && typeof data?.approval_token === 'string' && data.approval_token) {
        window.dispatchEvent(
          new CustomEvent('nova:approval-token-issued', {
            detail: { approvalId, approvalToken: data.approval_token, toolName: 'conversation' },
          })
        );
      }
    } catch {
      // Fail closed: do not mutate local approval state when backend call fails
    }
  };

  const handleRejectAction = async (msgId: string, approvalId: string) => {
    if (!approvalId) return;
    if (typeof window !== 'undefined' && window.novaDesktop?.respondInferenceApproval) {
      const ipcRes = await window.novaDesktop.respondInferenceApproval(approvalId, 'reject');
      if (ipcRes.ok) {
        updateApprovalBlockStatus(msgId, approvalId, 'rejected');
        appendSingleResultBlock(
          msgId,
          `b-rej-${approvalId}`,
          'Action rejected by user. No Windows system operation was executed.'
        );
      }
      return;
    }
    const token = typeof localStorage !== 'undefined' ? localStorage.getItem('nova_auth_token') : null;
    if (!token) return;
    try {
      const res = await fetch(
        `${APP_CONFIG.apiBaseUrl}/inference/approvals/${encodeURIComponent(approvalId)}/reject`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
        }
      );
      if (!res.ok) return;
      updateApprovalBlockStatus(msgId, approvalId, 'rejected');
    } catch {
      // Fail closed: do not mutate local approval state when backend call fails
    }
  };

  return {
    ...convState,
    handleSendMessage,
    handleStopStreaming,
    handleRegenerate,
    handleApproveAction,
    handleRejectAction,
  };
}
