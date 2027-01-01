import { APP_CONFIG } from '@/config/app.config';
import { ResponseBlock } from '../types/message';
import {
  ActivityStageId,
  ActivityStep,
  ActivityStepStatus,
  ACTIVITY_STAGE_LABELS,
  buildActivityFromInferenceResponse,
  createActivityStep,
  mergeActivitySteps,
} from '../types/activity';

export interface StreamUpdatePayload {
  thinkingStage?: string;
  streamingContent?: string;
  activitySteps?: ActivityStep[];
  isComplete?: boolean;
  cancelled?: boolean;
  failed?: boolean;
  incomplete?: boolean;
  blocks?: ResponseBlock[];
}

/**
 * Detects clearly truncated / incomplete model output without flagging
 * legitimate short answers (e.g. "42", "Yes.", "Hello!").
 */
export function isLikelyIncompleteOutput(rawText: string): boolean {
  const text = (rawText || '').trim();
  if (!text) return false;

  // Unclosed fenced code block
  const fenceMatches = text.match(/```/g);
  if (fenceMatches && fenceMatches.length % 2 === 1) return true;

  // Unclosed thinking tag
  if (text.includes('<think>') && !text.includes('</think>')) return true;

  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const lastLine = lines[lines.length - 1] || '';

  // Dangling bold section label with no body (e.g. "**Step-by-Step Explanation**:")
  if (/^\*\*[^*]{3,80}\*\*\s*:\s*$/.test(lastLine)) return true;

  // Dangling markdown heading with no body (e.g. "### Explanation:")
  if (/^#{1,6}\s+\S.*:\s*$/.test(lastLine)) return true;

  return false;
}

function parseBlocksFromText(rawText: string): ResponseBlock[] {
  let displayContent = rawText;
  
  // Format or strip thinking tags cleanly
  if (displayContent.includes('<think>') && displayContent.includes('</think>')) {
    const thinkStart = displayContent.indexOf('<think>');
    const thinkEnd = displayContent.indexOf('</think>') + 8;
    const thinkingText = displayContent.substring(thinkStart + 7, thinkEnd - 8).trim();
    const answerText = displayContent.substring(thinkEnd).trim();
    displayContent = answerText || thinkingText;
  } else if (displayContent.startsWith('<think>')) {
    displayContent = displayContent.replace('<think>', 'Thinking:\n').trim();
  }

  // Parse code blocks if present
  const codeBlockRegex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  const blocks: ResponseBlock[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = codeBlockRegex.exec(displayContent)) !== null) {
    const textBefore = displayContent.substring(lastIndex, match.index).trim();
    if (textBefore) {
      blocks.push({
        id: `b-txt-${Date.now()}-${blocks.length}`,
        type: 'markdown',
        content: textBefore,
      });
    }

    const language = match[1] || 'plaintext';
    const code = match[2].trim();
    blocks.push({
      id: `b-code-${Date.now()}-${blocks.length}`,
      type: 'code',
      codeData: {
        language,
        code,
        filename: `solution.${language === 'python' ? 'py' : language === 'javascript' || language === 'typescript' ? 'ts' : 'txt'}`,
      },
    });

    lastIndex = match.index + match[0].length;
  }

  const remainingText = displayContent.substring(lastIndex).trim();
  if (remainingText || blocks.length === 0) {
    blocks.push({
      id: `b-txt-${Date.now()}-${blocks.length}`,
      type: 'markdown',
      content: remainingText || displayContent,
    });
  }

  return blocks;
}

export async function executeRealStreamingResponse(
  prompt: string,
  onUpdate: (payload: StreamUpdatePayload) => void,
  abortSignal?: AbortSignal,
  history?: Array<{ role: string; content: string }>,
  conversationId?: string
): Promise<void> {
  let hasCompleted = false;
  const emitUpdate = (payload: StreamUpdatePayload) => {
    if (hasCompleted) return;
    if (payload.isComplete) hasCompleted = true;
    onUpdate(payload);
  };

  // Stage 1: Understanding (honest user-facing label; no internal jargon)
  emitUpdate({
    thinkingStage: 'UNDERSTANDING',
    streamingContent: '',
    activitySteps: [createActivityStep('understanding', 'understanding', 'active')],
  });

  // 0. Primary Strategy in Electron Desktop: Secure Main-Process Authenticated Streaming IPC
  // JWTs never enter renderer localStorage/sessionStorage. No silent fallback to tool-less Ollama.
  const canStreamElectron =
    typeof window !== 'undefined' &&
    typeof window.novaDesktop?.startInferenceStream === 'function' &&
    typeof window.novaDesktop?.onInferenceStreamEvent === 'function';

  if (canStreamElectron) {
    if (abortSignal?.aborted) return;
    const streamId = `s_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    let liveSteps: ActivityStep[] = [createActivityStep('understanding', 'understanding', 'active')];
    let streamAccumulated = '';
    let handledTerminal = false;
    let shouldFallbackToChat = false;

    const pushLiveStep = (
      stage: string,
      status: ActivityStepStatus,
      detail?: string
    ) => {
      if (!(stage in ACTIVITY_STAGE_LABELS)) return;
      const typedStage = stage as ActivityStageId;
      liveSteps = mergeActivitySteps(liveSteps, [
        createActivityStep(typedStage, typedStage, status, detail),
      ]);
    };

    const emitApprovalCard = (pendingCall: Record<string, any>): boolean => {
      if (!pendingCall?.approval_id) return false;
      handledTerminal = true;
      const toolName = String(pendingCall.tool_name || 'system_control');
      const args =
        pendingCall.arguments && typeof pendingCall.arguments === 'object'
          ? (pendingCall.arguments as Record<string, any>)
          : {};
      const toolAction = String(
        args.action ||
          args.app_name ||
          args.appName ||
          args.operation ||
          args.file_path ||
          'action'
      );
      let title: string;
      if (toolName === 'open_application') {
        title = `Launch application "${toolAction}" on this Windows machine?`;
      } else if (toolName === 'create_file') {
        title = `Create file "${String(args.file_path || toolAction)}" in the Nova workspace?`;
      } else if (toolName === 'file_operation') {
        const op = String(args.operation || 'modify');
        const src = String(args.source_path || '');
        const dst = args.destination_path ? ` → "${String(args.destination_path)}"` : '';
        title = `Perform file operation "${op}" on "${src}"${dst}?`;
      } else if (toolName === 'browser_navigate') {
        const navUrl = String(args.url || args.parameters?.url || '').trim();
        title = navUrl ? `Open ${navUrl} in visible Chrome?` : 'Navigate visible Chrome to requested URL?';
      } else if (toolName === 'browser_click') {
        const target = String(args.target || args.parameters?.target || '').trim();
        title = target ? `Click element "${target}" in visible Chrome?` : 'Click element in visible Chrome?';
      } else if (toolName === 'browser_type') {
        const target = String(args.target || args.parameters?.target || '').trim();
        const txt = String(args.text || args.parameters?.text || args.value || args.parameters?.value || '').trim();
        title = txt
          ? `Type "${txt.slice(0, 80)}" into "${target || 'input'}" in visible Chrome?`
          : `Type into "${target || 'input'}" in visible Chrome?`;
      } else if (toolName === 'browser_press_key') {
        const key = String(args.key || args.parameters?.key || '').trim();
        title = key ? `Press key "${key}" in visible Chrome?` : 'Press key in visible Chrome?';
      } else if (toolName === 'browser_download') {
        const dlUrl = String(args.url || args.parameters?.url || '').trim();
        title = dlUrl ? `Download ${dlUrl}?` : 'Download file in visible Chrome?';
      } else if (typeof pendingCall.action_description === 'string' && pendingCall.action_description.trim()) {
        title = pendingCall.action_description.trim();
      } else {
        title = `Execute ${toolName} (${toolAction}) on this Windows machine?`;
      }
      pushLiveStep('performing_action', 'done');
      emitUpdate({
        isComplete: true,
        thinkingStage: undefined,
        streamingContent: '',
        activitySteps: liveSteps,
        blocks: [
          {
            id: `b-appr-${pendingCall.approval_id}`,
            type: 'approval',
            approvalData: {
              id: String(pendingCall.approval_id),
              title,
              actionType: `${toolName}:${toolAction}`,
              riskLevel:
                toolAction === 'CLIPBOARD_SET' || args.operation === 'delete'
                  ? 'HIGH'
                  : 'MEDIUM',
              status: 'pending',
              toolName,
              toolAction,
              toolParameters:
                args.parameters && typeof args.parameters === 'object'
                  ? args.parameters
                  : undefined,
            },
          },
        ],
      });
      return true;
    };

    const unsubscribe = window.novaDesktop!.onInferenceStreamEvent!((ev) => {
      if (!ev || ev.streamId !== streamId) return;
      if (conversationId && ev.conversationId && ev.conversationId !== conversationId) return;
      if (handledTerminal) return;

      const evType = typeof ev.type === 'string' ? ev.type : '';
      if (evType === 'activity') {
        const stage = typeof ev.stage === 'string' ? ev.stage : '';
        const status: ActivityStepStatus =
          ev.status === 'done' || ev.status === 'error' || ev.status === 'cancelled'
            ? ev.status
            : 'active';
        const detail = typeof ev.detail === 'string' ? ev.detail : undefined;
        pushLiveStep(stage, status, detail);
        emitUpdate({
          thinkingStage: stage.toUpperCase(),
          streamingContent: streamAccumulated,
          activitySteps: liveSteps,
          blocks: streamAccumulated ? parseBlocksFromText(streamAccumulated) : undefined,
        });
      } else if (evType === 'token') {
        const tok = typeof ev.text === 'string' ? ev.text : '';
        if (!tok) return;
        streamAccumulated += tok;
        emitUpdate({
          thinkingStage: 'STREAMING',
          streamingContent: streamAccumulated,
          activitySteps: liveSteps,
          blocks: parseBlocksFromText(streamAccumulated),
        });
      } else if (evType === 'approval') {
        const pendingCall =
          ev.approval && typeof ev.approval === 'object'
            ? (ev.approval as Record<string, any>)
            : Array.isArray(ev.tool_calls)
              ? (ev.tool_calls.find((tc: any) => tc?.requires_approval && tc?.approval_id) as Record<string, any> | undefined)
              : undefined;
        if (pendingCall) {
          emitApprovalCard(pendingCall);
        }
      } else if (evType === 'cancelled') {
        handledTerminal = true;
        pushLiveStep('thinking', 'cancelled');
        const partial = streamAccumulated.trim();
        emitUpdate({
          isComplete: true,
          cancelled: true,
          thinkingStage: undefined,
          streamingContent: partial,
          activitySteps: liveSteps,
          blocks: partial
            ? parseBlocksFromText(`${partial}\n\n*(Stopped before completion)*`)
            : [{ id: `b-cancel-${Date.now()}`, type: 'markdown', content: '*(Stopped before completion)*' }],
        });
      } else if (evType === 'error') {
        const errCode = typeof ev.error === 'string' ? ev.error : 'STREAM_ERROR';
        if (errCode === 'IPC_HANDLER_MISSING') {
          shouldFallbackToChat = true;
          return;
        }
        handledTerminal = true;
        pushLiveStep('thinking', 'error');
        const friendly =
          errCode === 'AUTH_REQUIRED'
            ? 'Your session is not authenticated. Please sign in to run Nova Chat and Windows system tools.'
            : errCode === 'PERMISSION_DENIED'
              ? 'Your account does not have permission to execute this inference request.'
              : errCode === 'BACKEND_TIMEOUT' || errCode === 'OLLAMA_TIMEOUT'
                ? 'Local Nova backend timed out waiting for the model response. Please retry.'
                : errCode === 'BACKEND_UNAVAILABLE' || errCode === 'OLLAMA_UNAVAILABLE'
                  ? 'Local AI engine or backend is unavailable. Please ensure FastAPI and Ollama are running.'
                  : `Streaming inference failed (${errCode}).`;
        const partial = streamAccumulated.trim();
        const combined = partial ? `${partial}\n\n**Error**: ${friendly}` : `**Error**: ${friendly}`;
        emitUpdate({
          isComplete: true,
          failed: true,
          thinkingStage: undefined,
          streamingContent: combined,
          activitySteps: liveSteps,
          blocks: parseBlocksFromText(combined),
        });
      } else if (evType === 'done') {
        if (ev.execution_status === 'NEEDS_APPROVAL') {
          const fallbackCall = Array.isArray(ev.tool_calls)
            ? (ev.tool_calls.find((tc: any) => tc?.requires_approval && tc?.approval_id) as Record<string, any> | undefined)
            : undefined;
          if (fallbackCall && emitApprovalCard(fallbackCall)) {
            return;
          }
          handledTerminal = true;
          pushLiveStep('thinking', 'error');
          emitUpdate({
            isComplete: true,
            failed: true,
            thinkingStage: undefined,
            streamingContent: 'Approval is required, but approval metadata was missing. Action was not executed.',
            activitySteps: liveSteps,
            blocks: [
              {
                id: `b-appr-err-${Date.now()}`,
                type: 'markdown',
                content: '**Approval required**: Could not display the approval request metadata. Nothing was executed.',
              },
            ],
          });
          return;
        }
        handledTerminal = true;
        const partial = streamAccumulated.trim();
        if (partial) {
          const looksIncomplete = isLikelyIncompleteOutput(partial);
          const blocks = parseBlocksFromText(partial);
          if (looksIncomplete) {
            pushLiveStep('preparing_answer', 'error', 'Output appears incomplete');
            blocks.push({
              id: `b-incomplete-${Date.now()}`,
              type: 'markdown',
              content: '*(Note: Response appears incomplete and ended before the next section. No missing content was fabricated.)*',
            });
          }
          emitUpdate({
            isComplete: true,
            incomplete: looksIncomplete,
            thinkingStage: undefined,
            streamingContent: partial,
            activitySteps: liveSteps,
            blocks,
          });
        } else {
          emitUpdate({
            isComplete: true,
            failed: true,
            thinkingStage: undefined,
            streamingContent: 'Backend returned an empty response. No fabricated result was generated.',
            activitySteps: liveSteps,
            blocks: [
              {
                id: `b-err-${Date.now()}`,
                type: 'markdown',
                content: '**Error**: Backend returned an empty response. No simulated tool output was generated.',
              },
            ],
          });
        }
      }
    });

    const onAbort = () => {
      void window.novaDesktop?.cancelInferenceStream?.(streamId);
    };
    abortSignal?.addEventListener('abort', onAbort, { once: true });

    try {
      const safeHistory =
        history && history.length > 0
          ? history
              .filter((m) => m && typeof m.role === 'string' && typeof m.content === 'string')
              .map((m) => ({ role: m.role, content: m.content }))
          : undefined;
      const startRes = await window.novaDesktop!.startInferenceStream!({
        streamId,
        prompt,
        model: 'qwen3:8b',
        messages: safeHistory && safeHistory.length > 0 ? safeHistory : undefined,
        conversationId,
      });
      if (startRes?.error === 'IPC_HANDLER_MISSING') {
        shouldFallbackToChat = true;
      } else if (!handledTerminal && !shouldFallbackToChat) {
        if (
          startRes?.terminalApproval &&
          typeof startRes.terminalApproval === 'object' &&
          emitApprovalCard(startRes.terminalApproval as Record<string, any>)
        ) {
          return;
        }
        if (
          abortSignal?.aborted ||
          startRes?.cancelled ||
          startRes?.terminalStatus === 'CANCELLED'
        ) {
          pushLiveStep('thinking', 'cancelled');
          const partial = (streamAccumulated || (typeof startRes?.terminalContent === 'string' ? startRes.terminalContent : '')).trim();
          emitUpdate({
            isComplete: true,
            cancelled: true,
            thinkingStage: undefined,
            streamingContent: partial,
            activitySteps: liveSteps,
            blocks: partial
              ? parseBlocksFromText(`${partial}\n\n*(Stopped before completion)*`)
              : [{ id: `b-cancel-${Date.now()}`, type: 'markdown', content: '*(Stopped before completion)*' }],
          });
        } else if (!startRes?.ok || startRes?.terminalError || startRes?.terminalStatus === 'ERROR') {
          pushLiveStep('thinking', 'error');
          const errCode = startRes?.terminalError || startRes?.error || 'STREAM_ERROR';
          const partial = (streamAccumulated || (typeof startRes?.terminalContent === 'string' ? startRes.terminalContent : '')).trim();
          const msg = `Streaming inference failed (${errCode}).`;
          emitUpdate({
            isComplete: true,
            failed: true,
            thinkingStage: undefined,
            streamingContent: partial ? `${partial}\n\n${msg}` : msg,
            activitySteps: liveSteps,
            blocks: parseBlocksFromText(partial ? `${partial}\n\n**Error**: ${msg}` : `**Error**: ${msg}`),
          });
        } else if (
          streamAccumulated.trim() ||
          (typeof startRes?.terminalContent === 'string' && startRes.terminalContent.trim())
        ) {
          const accText = streamAccumulated.trim();
          const termText =
            typeof startRes?.terminalContent === 'string' ? startRes.terminalContent.trim() : '';
          // Prefer whichever buffer captured more complete output (guards against IPC lag)
          const finalText = termText.length > accText.length ? termText : accText;
          const missingTerminalDone = !startRes?.terminalStatus;
          const looksIncomplete = missingTerminalDone || isLikelyIncompleteOutput(finalText);
          const blocks = parseBlocksFromText(finalText);
          pushLiveStep('understanding', 'done');
          if (looksIncomplete) {
            pushLiveStep(
              'preparing_answer',
              'error',
              missingTerminalDone ? 'Stream closed before completion' : 'Output appears incomplete'
            );
            blocks.push({
              id: `b-incomplete-${Date.now()}`,
              type: 'markdown',
              content: missingTerminalDone
                ? '*(Note: Stream ended before completion; output may be incomplete. No missing content was fabricated.)*'
                : '*(Note: Response appears incomplete and ended before the next section. No missing content was fabricated.)*',
            });
          } else {
            pushLiveStep('preparing_answer', 'done');
          }
          emitUpdate({
            isComplete: true,
            incomplete: looksIncomplete,
            thinkingStage: undefined,
            streamingContent: finalText,
            activitySteps: liveSteps,
            blocks,
          });
        } else {
          // Never leave the UI stuck in "Stop generating" when a stream closes without a terminal event
          pushLiveStep('thinking', 'error');
          emitUpdate({
            isComplete: true,
            failed: true,
            thinkingStage: undefined,
            streamingContent: 'Stream ended without a final response. Nothing was executed.',
            activitySteps: liveSteps,
            blocks: [
              {
                id: `b-end-${Date.now()}`,
                type: 'markdown',
                content: '**Notice**: Stream ended without a final response. Nothing was executed.',
              },
            ],
          });
        }
      }
      if (!shouldFallbackToChat) {
        return;
      }
    } catch {
      if (!shouldFallbackToChat && !handledTerminal) {
        pushLiveStep('thinking', 'error');
        emitUpdate({
          isComplete: true,
          failed: true,
          thinkingStage: undefined,
          streamingContent: 'Desktop streaming bridge failed. No unverified response was generated.',
          activitySteps: liveSteps,
          blocks: [
            {
              id: `b-err-${Date.now()}`,
              type: 'markdown',
              content: '**Error**: Desktop streaming bridge failed. No unverified response was generated.',
            },
          ],
        });
        return;
      }
    } finally {
      abortSignal?.removeEventListener('abort', onAbort);
      unsubscribe();
    }
  }

  // 0b. Compatibility Fallback in Electron Desktop: Non-Streaming Main-Process Authenticated IPC Bridge
  // JWTs never enter renderer localStorage/sessionStorage. No silent fallback to tool-less Ollama.
  if (typeof window !== 'undefined' && typeof window.novaDesktop?.inferenceChat === 'function') {
    if (abortSignal?.aborted) return;
    emitUpdate({
      thinkingStage: 'THINKING',
      streamingContent: '',
      activitySteps: [
        createActivityStep('understanding', 'understanding', 'done'),
        createActivityStep('thinking', 'thinking', 'active'),
      ],
    });
    try {
      const safeHistory =
        history && history.length > 0
          ? history
              .filter((m) => m && typeof m.role === 'string' && typeof m.content === 'string')
              .map((m) => ({ role: m.role, content: m.content }))
          : undefined;
      const ipcRes = await window.novaDesktop.inferenceChat({
        prompt,
        model: 'qwen3:8b',
        messages: safeHistory && safeHistory.length > 0 ? safeHistory : undefined,
        conversationId,
      });
      if (abortSignal?.aborted) return;
      if (!ipcRes || typeof ipcRes !== 'object') {
        throw new Error('IPC_MALFORMED_RESPONSE');
      }
      if (ipcRes.ok && ipcRes.data) {
        const data = ipcRes.data as Record<string, any>;
        const pendingCall = Array.isArray(data?.tool_calls)
          ? data.tool_calls.find((tc: any) => tc?.requires_approval && tc?.approval_id)
          : null;
        if (data?.verification?.execution_status === 'NEEDS_APPROVAL' && pendingCall?.approval_id) {
          const toolName = String(pendingCall.tool_name || 'system_control');
          const toolAction = String(
            pendingCall.arguments?.action ||
              pendingCall.arguments?.app_name ||
              pendingCall.arguments?.appName ||
              'action'
          );
          const title =
            toolName === 'open_application'
              ? `Launch application "${toolAction}" on this Windows machine?`
              : `Execute ${toolName} (${toolAction}) on this Windows machine?`;
          emitUpdate({
            isComplete: true,
            thinkingStage: undefined,
            streamingContent: '',
            blocks: [
              {
                id: `b-appr-${pendingCall.approval_id}`,
                type: 'approval',
                approvalData: {
                  id: String(pendingCall.approval_id),
                  title,
                  actionType: `${toolName}:${toolAction}`,
                  riskLevel: toolAction === 'CLIPBOARD_SET' ? 'HIGH' : 'MEDIUM',
                  status: 'pending',
                  toolName,
                  toolAction,
                  toolParameters:
                    pendingCall.arguments?.parameters && typeof pendingCall.arguments.parameters === 'object'
                      ? pendingCall.arguments.parameters
                      : undefined,
                },
              },
            ],
          });
          return;
        }
        const content = typeof data.content === 'string' ? data.content : '';
        if (content) {
          emitUpdate({
            isComplete: true,
            thinkingStage: undefined,
            streamingContent: content,
            activitySteps: buildActivityFromInferenceResponse(data),
            blocks: parseBlocksFromText(content),
          });
          return;
        }
        emitUpdate({
          isComplete: true,
          thinkingStage: undefined,
          streamingContent: 'Backend returned an empty response. No fabricated result was generated.',
          activitySteps: buildActivityFromInferenceResponse(data, { failed: true }),
          blocks: [
            {
              id: `b-err-${Date.now()}`,
              type: 'markdown',
              content: '**Error**: Backend returned an empty response. No simulated tool output was generated.',
            },
          ],
        });
        return;
      }

      const reason = ipcRes.error || `HTTP_${ipcRes.status ?? 'ERROR'}`;
      const friendly =
        reason === 'AUTH_REQUIRED'
          ? 'Your session is not authenticated. Please sign in to run Nova Chat and Windows system tools.'
          : reason === 'PERMISSION_DENIED'
            ? 'Your account does not have permission to execute this inference request.'
            : reason === 'BACKEND_TIMEOUT'
              ? 'Local Nova backend timed out waiting for the model/tool response. Please retry.'
              : reason === 'BACKEND_UNAVAILABLE'
                ? 'Local Nova backend (http://127.0.0.1:8000) is offline. Start FastAPI to use authenticated Chat and tools.'
                : reason === 'IPC_HANDLER_MISSING'
                  ? 'Desktop main-process chat bridge is out of date. Please restart Nova Desktop so the updated build loads.'
                  : reason === 'IPC_INVOKE_FAILED'
                    ? 'Desktop IPC bridge call failed before reaching the backend. Please restart Nova Desktop.'
                    : `Backend inference failed (${reason}).`;
      emitUpdate({
        isComplete: true,
        thinkingStage: undefined,
        streamingContent: friendly,
        activitySteps: buildActivityFromInferenceResponse({}, { failed: true }),
        blocks: [
          {
            id: `b-err-${Date.now()}`,
            type: 'markdown',
            content: `**Error**: ${friendly}\n\nNova did not fall back to unverified direct model output.`,
          },
        ],
      });
      return;
    } catch (err) {
      const safeCode =
        err instanceof Error && err.message.startsWith('IPC_')
          ? err.message
          : err instanceof Error && err.message.includes('No handler registered')
            ? 'IPC_HANDLER_MISSING'
            : err instanceof Error
              ? err.name
              : 'UNKNOWN_ERROR';
      // Safe redacted log only: never log JWTs, passwords, or prompt contents
      console.error('[chat-bridge] inferenceChat threw', { code: safeCode });
      const msg =
        safeCode === 'IPC_HANDLER_MISSING'
          ? 'Desktop main-process chat bridge handler is missing. Please restart Nova Desktop.'
          : `Desktop authentication bridge failed (${safeCode}). Please retry or sign in again.`;
      emitUpdate({
        isComplete: true,
        thinkingStage: undefined,
        streamingContent: msg,
        blocks: [
          {
            id: `b-err-${Date.now()}`,
            type: 'markdown',
            content: `**Error**: ${msg} No unverified response was generated.`,
          },
        ],
      });
      return;
    }
  }

  const token = typeof localStorage !== 'undefined' ? localStorage.getItem('nova_auth_token') : null;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream, application/json',
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  let accumulatedText = '';

  // 1. Primary Strategy: Backend SSE Stream
  try {
    const streamUrl = `${APP_CONFIG.apiBaseUrl}/inference/stream`;
    const response = await fetch(streamUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        prompt,
        model: 'qwen3:8b',
        stream: true,
        messages: history && history.length > 0 ? history : undefined,
        conversation_id: conversationId,
      }),
      signal: abortSignal,
    });

    if (response.ok && response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      onUpdate({ thinkingStage: 'REASONING' });

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('data:')) {
            const dataText = line.startsWith('data: ') ? line.substring(6) : line.substring(5);
            if (dataText) {
              accumulatedText += dataText;
              const isStillThinking = accumulatedText.includes('<think>') && !accumulatedText.includes('</think>');
              onUpdate({
                thinkingStage: isStillThinking ? 'REASONING' : 'EXECUTING',
                streamingContent: accumulatedText,
                blocks: parseBlocksFromText(accumulatedText),
              });
            }
          }
        }
      }

      if (accumulatedText.trim()) {
        onUpdate({
          isComplete: true,
          thinkingStage: undefined,
          streamingContent: accumulatedText,
          blocks: parseBlocksFromText(accumulatedText),
        });
        return;
      }
    }
  } catch (streamErr: any) {
    if (abortSignal?.aborted) return;
    console.warn('Backend SSE stream encountered error, attempting direct inference fallback:', streamErr);
  }

  // 2. Secondary Strategy: Backend Non-Streaming POST
  try {
    const chatUrl = `${APP_CONFIG.apiBaseUrl}/inference/chat`;
    const res = await fetch(chatUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        prompt,
        model: 'qwen3:8b',
        messages: history && history.length > 0 ? history : undefined,
        conversation_id: conversationId,
      }),
      signal: abortSignal,
    });

    if (res.ok) {
      const data = await res.json();
      const pendingCall = Array.isArray(data?.tool_calls)
        ? data.tool_calls.find((tc: any) => tc?.requires_approval && tc?.approval_id)
        : null;
      let content = data.content || '';
      if (data?.verification?.execution_status === 'NEEDS_APPROVAL' && pendingCall?.approval_id) {
        content = `${content}\n\n**Approval Required**: \`${pendingCall.approval_id}\` for tool \`${pendingCall.tool_name || 'sensitive_action'}\`.`.trim();
      }
      if (content) {
        onUpdate({
          isComplete: true,
          thinkingStage: undefined,
          streamingContent: content,
          blocks: parseBlocksFromText(content),
        });
        return;
      }
    }
  } catch (chatErr) {
    console.warn('Backend chat inference unavailable, attempting local Ollama direct fallback:', chatErr);
  }

  // 3. Resilient Local Fallback: Direct Ollama Execution (non-Electron browser mode only)
  let fallbackErrorDetail = 'No inference endpoint responded.';
  try {
    const ollamaUrl = `${APP_CONFIG.ollamaBaseUrl}/api/generate`;
    const res = await fetch(ollamaUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'qwen3:8b',
        prompt,
        stream: false,
        think: false,
        keep_alive: '15m',
      }),
      signal: abortSignal,
    });

    if (res.ok) {
      const data = await res.json();
      const content = data.response || data.thinking || '';
      if (content) {
        onUpdate({
          isComplete: true,
          thinkingStage: undefined,
          streamingContent: content,
          blocks: parseBlocksFromText(content),
        });
        return;
      }
      fallbackErrorDetail = 'Ollama returned an empty response body.';
    } else if (res.status === 404) {
      fallbackErrorDetail = "Model 'qwen3:8b' was not found in Ollama.";
    } else {
      fallbackErrorDetail = `Ollama returned HTTP ${res.status}.`;
    }
  } catch (ollamaErr: any) {
    if (ollamaErr?.name === 'AbortError') return;
    fallbackErrorDetail = `Ollama request error (${ollamaErr?.name || 'NetworkError'}: ${ollamaErr?.message || 'connection failed'}).`;
    console.error('All inference strategies failed:', ollamaErr);
  }

  // 4. If all fail, display transparent diagnostic error (Never fake or return mock generic response)
  onUpdate({
    isComplete: true,
    thinkingStage: undefined,
    streamingContent: `Local inference failed: ${fallbackErrorDetail}`,
    blocks: [
      {
        id: `b-err-${Date.now()}`,
        type: 'markdown',
        content:
          `**Error**: Local inference failed (${fallbackErrorDetail}).\n\nEndpoint: \`${APP_CONFIG.ollamaBaseUrl}\` • Model: \`qwen3:8b\`.\nIf using Nova Desktop, sign in and ensure the FastAPI backend is running on \`${APP_CONFIG.backendBaseUrl}\`.`,
      },
    ],
  });
}
