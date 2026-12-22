import { useState, useCallback, useEffect, useRef } from 'react';
import { UniversalCommand, CommandSource } from '../types/command';
import { MockCommandRouter } from '../mock/mockCommandRouter';
import { APP_CONFIG } from '@/config/app.config';

export const useUniversalCommand = () => {
  const [router] = useState(() => new MockCommandRouter());

  const [currentCommand, setCurrentCommand] = useState<UniversalCommand | null>(null);
  const [commandHistory, setCommandHistory] = useState<UniversalCommand[]>([]);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [drawerDomain, setDrawerDomain] = useState<string | null>(null);
  const [isExecuting, setIsExecuting] = useState(false);
  const currentCommandRef = useRef<UniversalCommand | null>(null);
  currentCommandRef.current = currentCommand;

  const cancelExecution = useCallback(() => {
    setIsExecuting(false);
    if (currentCommand) {
      const cancelledCmd: UniversalCommand = {
        ...currentCommand,
        executionState: 'CANCELLED',
        result: {
          success: false,
          message: 'Execution cancelled by operator.',
          durationSeconds: 0.1,
          errorReason: 'USER_CANCELLED',
        },
      };
      setCurrentCommand(cancelledCmd);
      setCommandHistory((prev) => [cancelledCmd, ...prev]);
    }
  }, [currentCommand]);

  const executeViaBackendGateway = useCallback(
    async (
      cmd: UniversalCommand,
      rawInput: string,
      approvalToken?: string
    ): Promise<UniversalCommand> => {
      const token = typeof localStorage !== 'undefined' ? localStorage.getItem('nova_auth_token') : null;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const systemPrompt = `You are Nova, an intelligent personal AI operating assistant with an Indian Professional persona.
- Mature, composed, warm, articulate, and direct.
- Concise by default; provide explanations when requested.
- Avoid repetitive greetings and do not call the user "sir" in every sentence.
- You understand and speak English (Indian English), Tamil, and Hindi fluently, including natural code-switching (Tanglish, Hinglish).
- Always reply in the language the user speaks to you.
- Confirm actions cleanly and intelligently.`;

      const res = await fetch(`${APP_CONFIG.apiBaseUrl}/inference/chat`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          prompt: rawInput,
          model: 'qwen3:8b',
          system_prompt: systemPrompt,
          use_deterministic_tools: true,
          tools_enabled: true,
          ...(approvalToken ? { approval_token: approvalToken } : {}),
        }),
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(errBody || `Backend inference returned HTTP ${res.status}`);
      }

      const data = await res.json();
      const execStatus = data?.verification?.execution_status;
      const pendingCall = Array.isArray(data?.tool_calls)
        ? data.tool_calls.find((tc: any) => tc?.requires_approval && tc?.approval_id)
        : null;

      if (execStatus === 'NEEDS_APPROVAL' || pendingCall?.approval_id) {
        const approvalId = pendingCall?.approval_id as string | undefined;
        return {
          ...cmd,
          context: {
            ...cmd.context,
            pendingApprovalId: approvalId,
            pendingToolName: pendingCall?.tool_name,
          },
          executionState: 'AWAITING_APPROVAL',
          result: {
            success: false,
            message:
              data.content ||
              `Action requires server approval${approvalId ? ` (${approvalId})` : ''}.`,
            durationSeconds: (data.latency_ms || 0) / 1000,
          },
        };
      }

      const realAnswer = data.content || 'Operation completed.';
      return {
        ...cmd,
        executionState: 'COMPLETED',
        result: {
          success: true,
          message: realAnswer,
          durationSeconds: (data.latency_ms || 500) / 1000,
        },
      };
    },
    []
  );

  const processCommand = useCallback(
    async (
      rawInput: string,
      source: CommandSource = 'TEXT',
      attachments?: { files?: any[]; vision?: any }
    ): Promise<UniversalCommand | null> => {
      if (!rawInput.trim()) return null;
      setIsExecuting(true);

      // Step 1: Canonical Command Understanding & Plan Routing
      const cmd = router.routeCommand(rawInput, source);
      if (attachments) {
        cmd.context = {
          ...cmd.context,
          attachments: attachments.files || [],
          vision: attachments.vision || null,
        };
      }

      setCurrentCommand(cmd);

      // Check if command is requesting a subsystem navigation view
      const lower = rawInput.toLowerCase();
      if (lower.includes('show agent') || lower.includes('view agent')) {
        setDrawerDomain('agents');
        setIsDrawerOpen(true);
      } else if (lower.includes('show mission') || lower.includes('view mission')) {
        setDrawerDomain('missions');
        setIsDrawerOpen(true);
      } else if (lower.includes('show device') || lower.includes('view device')) {
        setDrawerDomain('device-control');
        setIsDrawerOpen(true);
      } else if (lower.includes('show memory') || lower.includes('view memory')) {
        setDrawerDomain('memory');
        setIsDrawerOpen(true);
      }

      // Step 2: Single Authoritative Security & Execution Boundary via FastAPI Backend
      try {
        const resultCmd = await executeViaBackendGateway(cmd, rawInput);
        setCurrentCommand(resultCmd);
        if (resultCmd.executionState !== 'AWAITING_APPROVAL') {
          setCommandHistory((prev) => [resultCmd, ...prev]);
        }
        return resultCmd;
      } catch (backendErr: any) {
        const failedCmd: UniversalCommand = {
          ...cmd,
          executionState: 'FAILED',
          result: {
            success: false,
            message: backendErr?.message || 'Backend execution service unavailable.',
            durationSeconds: 0.1,
            errorReason: 'BACKEND_UNAVAILABLE',
          },
        };
        setCurrentCommand(failedCmd);
        setCommandHistory((prev) => [failedCmd, ...prev]);
        return failedCmd;
      } finally {
        setIsExecuting(false);
      }
    },
    [router, executeViaBackendGateway]
  );

  const approveCurrentCommand = useCallback(async () => {
    if (!currentCommand) return;
    const pendingApprovalId = currentCommand.context?.pendingApprovalId as string | undefined;
    if (!pendingApprovalId) {
      const failedCmd: UniversalCommand = {
        ...currentCommand,
        executionState: 'FAILED',
        result: {
          success: false,
          message: 'Missing server-issued approval ID; local approval bypass is prohibited.',
          durationSeconds: 0,
          errorReason: 'MISSING_APPROVAL_ID',
        },
      };
      setCurrentCommand(failedCmd);
      return;
    }

    setIsExecuting(true);
    const approvedCmd: UniversalCommand = {
      ...currentCommand,
      executionState: 'EXECUTING',
    };
    setCurrentCommand(approvedCmd);

    try {
      const token = typeof localStorage !== 'undefined' ? localStorage.getItem('nova_auth_token') : null;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const approveRes = await fetch(
        `${APP_CONFIG.apiBaseUrl}/inference/approvals/${encodeURIComponent(pendingApprovalId)}/approve`,
        { method: 'POST', headers }
      );
      if (!approveRes.ok) {
        throw new Error(`Approval failed with HTTP ${approveRes.status}`);
      }
      const approveData = await approveRes.json();
      const approvalToken = approveData.approval_token as string;

      const finishedCmd = await executeViaBackendGateway(
        approvedCmd,
        currentCommand.rawInput,
        approvalToken
      );
      setCurrentCommand(finishedCmd);
      setCommandHistory((prev) => [finishedCmd, ...prev]);
    } catch (err: any) {
      const failedCmd: UniversalCommand = {
        ...approvedCmd,
        executionState: 'FAILED',
        result: {
          success: false,
          message: err?.message || 'Approval execution failed.',
          durationSeconds: 0.1,
          errorReason: 'APPROVAL_FAILED',
        },
      };
      setCurrentCommand(failedCmd);
      setCommandHistory((prev) => [failedCmd, ...prev]);
    } finally {
      setIsExecuting(false);
    }
  }, [currentCommand, executeViaBackendGateway]);

  const rejectCurrentCommand = useCallback(async () => {
    if (!currentCommand) return;
    const pendingApprovalId = currentCommand.context?.pendingApprovalId as string | undefined;
    if (pendingApprovalId) {
      try {
        const token = typeof localStorage !== 'undefined' ? localStorage.getItem('nova_auth_token') : null;
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (token) headers['Authorization'] = `Bearer ${token}`;
        await fetch(
          `${APP_CONFIG.apiBaseUrl}/inference/approvals/${encodeURIComponent(pendingApprovalId)}/reject`,
          { method: 'POST', headers }
        );
      } catch {
        // Fail closed locally regardless of reject network error
      }
    }
    const deniedCmd: UniversalCommand = {
      ...currentCommand,
      executionState: 'DENIED',
      result: {
        success: false,
        message: 'Command execution authorization was denied by operator.',
        durationSeconds: 0.1,
        errorReason: 'SECURITY_APPROVAL_DENIED',
      },
    };
    setCurrentCommand(deniedCmd);
    setCommandHistory((prev) => [deniedCmd, ...prev]);
    setIsExecuting(false);
  }, [currentCommand]);

  const openDrawer = (domain?: string) => {
    if (domain) setDrawerDomain(domain);
    setIsDrawerOpen(true);
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleApprovalTokenIssued = async (evt: Event) => {
      const detail = (evt as CustomEvent<{ approvalId?: string; approvalToken?: string }>).detail;
      const pending = currentCommandRef.current;
      const approvalToken = detail?.approvalToken?.trim();
      const pendingId = pending?.context?.pendingApprovalId as string | undefined;
      if (
        !pending ||
        !approvalToken ||
        pending.executionState !== 'AWAITING_APPROVAL' ||
        (pendingId && detail?.approvalId && pendingId !== detail.approvalId)
      ) {
        return;
      }
      setIsExecuting(true);
      const executingCmd: UniversalCommand = { ...pending, executionState: 'EXECUTING' };
      setCurrentCommand(executingCmd);
      try {
        const finishedCmd = await executeViaBackendGateway(executingCmd, pending.rawInput, approvalToken);
        setCurrentCommand(finishedCmd);
        setCommandHistory((prev) => [finishedCmd, ...prev]);
      } catch (err: any) {
        const failedCmd: UniversalCommand = {
          ...executingCmd,
          executionState: 'FAILED',
          result: {
            success: false,
            message: err?.message || 'Approved command resumption failed.',
            durationSeconds: 0.1,
            errorReason: 'APPROVAL_RESUMPTION_FAILED',
          },
        };
        setCurrentCommand(failedCmd);
        setCommandHistory((prev) => [failedCmd, ...prev]);
      } finally {
        setIsExecuting(false);
      }
    };
    window.addEventListener('nova:approval-token-issued', handleApprovalTokenIssued);
    return () => window.removeEventListener('nova:approval-token-issued', handleApprovalTokenIssued);
  }, [executeViaBackendGateway]);

  const closeDrawer = () => {
    setIsDrawerOpen(false);
  };

  return {
    currentCommand,
    commandHistory,
    isExecuting,
    processCommand,
    approveCurrentCommand,
    rejectCurrentCommand,
    cancelCommand: cancelExecution,
    cancelExecution,
    isDrawerOpen,
    drawerDomain,
    openDrawer,
    closeDrawer,
  };
};

export default useUniversalCommand;
