import { useEffect, useRef } from 'react';
import { APP_CONFIG } from '@/config/app.config';
import { useConversationState, isPersistedConversationId } from './useConversationState';
import { ConversationMessage, AttachmentFile } from '../types/message';
import { executeRealStreamingResponse } from '../services/realConversationEngine';
import { conversationApiService } from '@/services/api/conversationApiService';

export function useConversation() {
  const convState = useConversationState();
  const abortControllerRef = useRef<AbortController | null>(null);
  const persistedMessageIdsRef = useRef<Set<string>>(new Set());
  const tempToRealIdRef = useRef<Map<string, string>>(new Map());
  const pendingCreateRef = useRef<Map<string, Promise<string>>>(new Map());
  const inFlightApprovalsRef = useRef<Set<string>>(new Set());

  const ensurePersistedConversation = (currentId: string, titleHint: string): Promise<string> => {
    if (isPersistedConversationId(currentId)) return Promise.resolve(currentId);
    const mapped = tempToRealIdRef.current.get(currentId);
    if (mapped) return Promise.resolve(mapped);
    const inFlight = pendingCreateRef.current.get(currentId);
    if (inFlight) return inFlight;

    const title = titleHint.trim().slice(0, 60) || 'New Conversation';
    const promise = conversationApiService
      .createConversation(title)
      .then((created) => {
        if (!created?.id) {
          convState.setPersistenceState('OFFLINE');
          return currentId;
        }
        tempToRealIdRef.current.set(currentId, created.id);
        convState.conversationsRef.current = convState.conversationsRef.current.map((c) =>
          c.id === currentId ? { ...c, id: created.id, title: created.title } : c
        );
        convState.setConversations((prev) =>
          prev.map((c) => (c.id === currentId ? { ...c, id: created.id, title: created.title } : c))
        );
        // Only swap active ID if the user is still viewing this exact draft
        if (convState.activeConvIdRef.current === currentId) {
          convState.setActiveConversationId(created.id);
        }
        convState.setPersistenceState('PERSISTED');
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('nova:conversations-updated'));
        }
        return created.id;
      })
      .finally(() => {
        pendingCreateRef.current.delete(currentId);
      });

    pendingCreateRef.current.set(currentId, promise);
    return promise;
  };

  const persistMessageOnce = async (localMsgId: string, convId: string, role: string, content: string) => {
    const clean = content.trim();
    if (!clean || !isPersistedConversationId(convId)) return;
    if (persistedMessageIdsRef.current.has(localMsgId)) return;
    persistedMessageIdsRef.current.add(localMsgId);
    const saved = await conversationApiService.addMessage(convId, role, clean);
    if (!saved?.id) {
      persistedMessageIdsRef.current.delete(localMsgId);
      convState.setPersistenceState('OFFLINE');
      return;
    }
    persistedMessageIdsRef.current.add(saved.id);
    convState.setPersistenceState('PERSISTED');
    convState.setConversations((prev) =>
      prev.map((c) =>
        c.id !== convId
          ? c
          : {
              ...c,
              messages: c.messages.map((m) => (m.id === localMsgId ? { ...m, id: saved.id } : m)),
            }
      )
    );
  };

  const handleSendMessage = (prompt: string, attachments?: AttachmentFile[]) => {
    const activeId = convState.activeConvIdRef.current ?? convState.activeConversationId;
    if (!prompt.trim() || !activeId) return;
    // Resolve any already-mapped temp ID synchronously so rapid follow-ups target the real UUID
    const targetConvId = tempToRealIdRef.current.get(activeId) ?? activeId;

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const abortController = new AbortController();
    abortControllerRef.current = abortController;

    const userMsgId = `msg_user_${Date.now()}`;
    const userMsg: ConversationMessage = {
      id: userMsgId,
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
        if (c.id === targetConvId) {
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

    // Extract prior turns for multi-turn conversational context using the live ref
    const currentConv = convState.conversationsRef.current.find(
      (c) => c.id === targetConvId || c.id === activeId
    );
    const priorTurns = (currentConv?.messages || [])
      .filter((m) => m.content && m.status === 'complete')
      .map((m) => ({ role: m.role, content: m.content }));

    // Ensure backend conversation exists and persist user message (preserved even if inference fails)
    const convIdPromise = ensurePersistedConversation(targetConvId, prompt.slice(0, 60)).then(
      async (realConvId) => {
        await persistMessageOnce(userMsgId, realConvId, 'user', prompt);
        return realConvId;
      }
    );

    // Run real streaming response from backend / Ollama
    executeRealStreamingResponse(
      prompt,
      (update) => {
        // Ignore stale updates from a superseded or cancelled request
        if (abortControllerRef.current !== abortController) return;
        convState.setCurrentThinkingStage(update.thinkingStage || null);
        const resolvedContent =
          update.blocks && update.blocks.length > 0
            ? update.blocks
                .filter((b) => !b.id.startsWith('b-incomplete-'))
                .map((b) => (b.content ? b.content : b.codeData?.code ? `\`\`\`${b.codeData.language}\n${b.codeData.code}\n\`\`\`` : ''))
                .filter(Boolean)
                .join('\n\n')
            : update.streamingContent || '';

        const nextStatus: ConversationMessage['status'] = !update.isComplete
          ? 'streaming'
          : update.cancelled || update.failed || update.incomplete
            ? 'error'
            : 'complete';

        const mappedTargetId = tempToRealIdRef.current.get(targetConvId);
        convState.setConversations((prev) =>
          prev.map((c) => {
            if (c.id === targetConvId || (mappedTargetId && c.id === mappedTargetId)) {
              return {
                ...c,
                messages: c.messages.map((m) => {
                  if (m.id === assistantMsgId) {
                    return {
                      ...m,
                      status: nextStatus,
                      thinkingStage: update.thinkingStage,
                      activitySteps: update.activitySteps ?? m.activitySteps,
                      blocks: update.blocks || m.blocks,
                      content: update.streamingContent || resolvedContent || m.content,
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
          if (
            resolvedContent.trim() &&
            !update.cancelled &&
            !update.failed &&
            !abortController.signal.aborted
          ) {
            void convIdPromise.then((realConvId) =>
              persistMessageOnce(assistantMsgId, realConvId, 'assistant', resolvedContent)
            );
          }
        }
      },
      abortController.signal,
      priorTurns,
      targetConvId
    );
  };

  const handleStopStreaming = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    convState.setConversations((prev) =>
      prev.map((c) => {
        if (c.id !== convState.activeConversationId) return c;
        return {
          ...c,
          messages: c.messages.map((m) => {
            if (m.status !== 'streaming' && m.status !== 'thinking') return m;
            const nextSteps = (m.activitySteps || []).map((s) =>
              s.status === 'active' ? { ...s, status: 'cancelled' as const } : s
            );
            const partial = (m.content || '').trim();
            return {
              ...m,
              status: 'error',
              thinkingStage: undefined,
              activitySteps: nextSteps.length > 0 ? nextSteps : m.activitySteps,
              content: partial ? `${partial}\n\n*(Stopped before completion)*` : '*(Stopped before completion)*',
              blocks: partial
                ? [...(m.blocks || []), { id: `b-stop-${Date.now()}`, type: 'markdown', content: '*(Stopped before completion)*' }]
                : [{ id: `b-stop-${Date.now()}`, type: 'markdown', content: '*(Stopped before completion)*' }],
            };
          }),
        };
      })
    );
    convState.setIsStreaming(false);
    convState.setCurrentThinkingStage(null);
  };

  // Cancel any in-flight stream immediately when switching conversations or starting a new chat
  // so Conv A's Ollama generation unwinds immediately and never leaks into or blocks Conv B.
  useEffect(() => {
    const cancelOnSwitch = () => {
      if (!abortControllerRef.current) return;
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
      if (typeof window !== 'undefined') {
        void window.novaDesktop?.cancelInferenceStream?.();
      }
      convState.setIsStreaming(false);
      convState.setCurrentThinkingStage(null);
    };
    window.addEventListener('nova:new-conversation', cancelOnSwitch);
    window.addEventListener('nova:select-conversation', cancelOnSwitch);
    return () => {
      window.removeEventListener('nova:new-conversation', cancelOnSwitch);
      window.removeEventListener('nova:select-conversation', cancelOnSwitch);
    };
  }, [convState.setCurrentThinkingStage, convState.setIsStreaming]);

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
    status: 'approved' | 'executing' | 'executed' | 'failed' | 'rejected' | 'expired',
    targetConvId?: string | null
  ) => {
    const convMatchId = targetConvId ?? convState.activeConversationId;
    convState.setConversations((prev) =>
      prev.map((c) => {
        if (c.id === convMatchId) {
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

  const appendSingleResultBlock = (
    msgId: string,
    blockId: string,
    text: string,
    targetConvId?: string | null
  ) => {
    const convMatchId = targetConvId ?? convState.activeConversationId;
    convState.setConversations((prev) =>
      prev.map((c) => {
        if (c.id !== convMatchId) return c;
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

  const isExpiredOrStaleApprovalError = (errorText: string, status?: number): boolean => {
    if (status === 404) return true;
    const lower = (errorText || '').toLowerCase();
    return (
      lower.includes('expired') ||
      lower.includes('not found') ||
      lower.includes('already been consumed') ||
      lower.includes('previously rejected') ||
      lower.includes('no longer valid')
    );
  };

  const handleApproveAction = async (msgId: string, approvalId: string) => {
    if (!approvalId) return;
    if (inFlightApprovalsRef.current.has(approvalId)) return;
    inFlightApprovalsRef.current.add(approvalId);
    const owningConvId = convState.activeConversationId;
    try {
      if (typeof window !== 'undefined' && window.novaDesktop?.respondInferenceApproval) {
        updateApprovalBlockStatus(msgId, approvalId, 'executing', owningConvId);
        const ipcRes = await window.novaDesktop.respondInferenceApproval(approvalId, 'approve');
        if (ipcRes.ok && ipcRes.nativeResult?.status === 'COMPLETED') {
          updateApprovalBlockStatus(msgId, approvalId, 'executed', owningConvId);
          appendSingleResultBlock(
            msgId,
            `b-res-${approvalId}`,
            formatNativeResultMarkdown(ipcRes.nativeResult),
            owningConvId
          );
          const rd = ipcRes.nativeResult.resultData || {};
          if (
            rd.workflow_state === 'AWAITING_APPROVAL' &&
            typeof rd.pending_approval_id === 'string' &&
            rd.pending_approval_id
          ) {
            const nextApprovalId = rd.pending_approval_id;
            const nextToolName =
              typeof rd.pending_tool_name === 'string' && rd.pending_tool_name
                ? rd.pending_tool_name
                : 'browser_action';
            const preview =
              typeof rd.pending_action_preview === 'string' && rd.pending_action_preview.trim()
                ? rd.pending_action_preview.trim()
                : `Execute ${nextToolName} in Chrome?`;
            const convMatchId = owningConvId ?? convState.activeConversationId;
            convState.setConversations((prev) =>
              prev.map((c) => {
                if (c.id !== convMatchId) return c;
                return {
                  ...c,
                  messages: c.messages.map((m) => {
                    if (m.id !== msgId) return m;
                    const existing = m.blocks || [];
                    const blockId = `b-appr-${nextApprovalId}`;
                    if (existing.some((b) => b.id === blockId)) return m;
                    return {
                      ...m,
                      blocks: [
                        ...existing,
                        {
                          id: blockId,
                          type: 'approval',
                          approvalData: {
                            id: nextApprovalId,
                            title: preview,
                            actionType: `${nextToolName}:action`,
                            riskLevel: 'MEDIUM',
                            status: 'pending',
                            toolName: nextToolName,
                            toolAction: 'action',
                          },
                        },
                      ],
                    };
                  }),
                };
              })
            );
          }
        } else if (ipcRes.ok) {
          updateApprovalBlockStatus(msgId, approvalId, 'approved', owningConvId);
          appendSingleResultBlock(
            msgId,
            `b-res-${approvalId}`,
            'Action was approved by owner, but no desktop executor was matched for this tool type.',
            owningConvId
          );
        } else if (isExpiredOrStaleApprovalError(ipcRes.error || '')) {
          updateApprovalBlockStatus(msgId, approvalId, 'expired', owningConvId);
          appendSingleResultBlock(
            msgId,
            `b-exp-${approvalId}`,
            `Approval is no longer valid (${ipcRes.error || 'EXPIRED_OR_NOT_FOUND'}). Nothing was executed.`,
            owningConvId
          );
        } else {
          updateApprovalBlockStatus(msgId, approvalId, 'failed', owningConvId);
          appendSingleResultBlock(
            msgId,
            `b-err-${approvalId}`,
            `Approved action could not be completed (${ipcRes.error || 'ERROR'}). No result was fabricated.`,
            owningConvId
          );
        }
        return;
      }
      const token = typeof localStorage !== 'undefined' ? localStorage.getItem('nova_auth_token') : null;
      if (!token) return;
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
      if (!res.ok) {
        if (res.status === 404 || res.status === 400) {
          updateApprovalBlockStatus(msgId, approvalId, 'expired', owningConvId);
        }
        return;
      }
      const data = await res.json().catch(() => ({}));
      updateApprovalBlockStatus(msgId, approvalId, 'approved', owningConvId);
      if (typeof window !== 'undefined' && typeof data?.approval_token === 'string' && data.approval_token) {
        window.dispatchEvent(
          new CustomEvent('nova:approval-token-issued', {
            detail: { approvalId, approvalToken: data.approval_token, toolName: 'conversation' },
          })
        );
      }
    } catch {
      // Fail closed: do not mutate local approval state when backend call fails
    } finally {
      inFlightApprovalsRef.current.delete(approvalId);
    }
  };

  const handleRejectAction = async (msgId: string, approvalId: string) => {
    if (!approvalId) return;
    if (inFlightApprovalsRef.current.has(approvalId)) return;
    inFlightApprovalsRef.current.add(approvalId);
    const owningConvId = convState.activeConversationId;
    try {
      if (typeof window !== 'undefined' && window.novaDesktop?.respondInferenceApproval) {
        const ipcRes = await window.novaDesktop.respondInferenceApproval(approvalId, 'reject');
        if (ipcRes.ok) {
          updateApprovalBlockStatus(msgId, approvalId, 'rejected', owningConvId);
          appendSingleResultBlock(
            msgId,
            `b-rej-${approvalId}`,
            'Action rejected by user. No Windows system operation was executed.',
            owningConvId
          );
        } else if (isExpiredOrStaleApprovalError(ipcRes.error || '')) {
          updateApprovalBlockStatus(msgId, approvalId, 'expired', owningConvId);
          appendSingleResultBlock(
            msgId,
            `b-exp-${approvalId}`,
            `Approval is no longer valid (${ipcRes.error || 'EXPIRED_OR_NOT_FOUND'}). Nothing was executed.`,
            owningConvId
          );
        }
        return;
      }
      const token = typeof localStorage !== 'undefined' ? localStorage.getItem('nova_auth_token') : null;
      if (!token) return;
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
      if (!res.ok) {
        if (res.status === 404 || res.status === 400) {
          updateApprovalBlockStatus(msgId, approvalId, 'expired', owningConvId);
        }
        return;
      }
      updateApprovalBlockStatus(msgId, approvalId, 'rejected', owningConvId);
    } catch {
      // Fail closed: do not mutate local approval state when backend call fails
    } finally {
      inFlightApprovalsRef.current.delete(approvalId);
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
