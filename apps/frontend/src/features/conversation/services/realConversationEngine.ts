import { APP_CONFIG } from '@/config/app.config';
import { ResponseBlock } from '../types/message';

export interface StreamUpdatePayload {
  thinkingStage?: string;
  streamingContent?: string;
  isComplete?: boolean;
  blocks?: ResponseBlock[];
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

  // Stage 1: Understanding & Reasoning
  emitUpdate({
    thinkingStage: 'UNDERSTANDING',
    streamingContent: 'Analyzing prompt intent...',
  });

  // 0. Primary Strategy in Electron Desktop: Secure Main-Process Authenticated IPC Bridge
  // JWTs never enter renderer localStorage/sessionStorage. No silent fallback to tool-less Ollama.
  if (typeof window !== 'undefined' && typeof window.novaDesktop?.inferenceChat === 'function') {
    if (abortSignal?.aborted) return;
    emitUpdate({
      thinkingStage: 'EXECUTING',
      streamingContent: 'Running local model...',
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
            blocks: parseBlocksFromText(content),
          });
          return;
        }
        emitUpdate({
          isComplete: true,
          thinkingStage: undefined,
          streamingContent: 'Backend returned an empty response. No fabricated result was generated.',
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
