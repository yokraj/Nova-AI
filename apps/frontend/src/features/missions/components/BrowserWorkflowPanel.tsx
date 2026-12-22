import React, { useCallback, useEffect, useState } from 'react';
import {
  Globe,
  Play,
  Pause,
  RotateCcw,
  XCircle,
  RefreshCw,
  ShieldAlert,
  Lock,
  AlertTriangle,
  CheckCircle2,
  Clock,
} from 'lucide-react';
import { cn } from '@/utils/cn';
import { SecurityApprovalBanner } from '@/features/dashboard/components/SecurityApprovalBanner';
import { browserWorkflowApi, BrowserWorkflowStatus } from '../api/browserWorkflowApi';

export const BrowserWorkflowPanel: React.FC = () => {
  const [goal, setGoal] = useState('');
  const [workflows, setWorkflows] = useState<BrowserWorkflowStatus[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [issuedApprovalTokens, setIssuedApprovalTokens] = useState<Record<string, string>>({});

  const refreshWorkflows = useCallback(async () => {
    try {
      const list = await browserWorkflowApi.list();
      setWorkflows(list);
      setActiveId((prev) => (prev && list.some((w) => w.workflowId === prev) ? prev : list[0]?.workflowId || null));
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refreshWorkflows();
  }, [refreshWorkflows]);

  // Listen for single-use approval tokens issued by SecurityApprovalBanner
  useEffect(() => {
    const onTokenIssued = (evt: Event) => {
      const detail = (evt as CustomEvent<{ approvalId?: string; approvalToken?: string }>).detail;
      if (detail?.approvalId && detail?.approvalToken) {
        setIssuedApprovalTokens((prev) => ({ ...prev, [detail.approvalId!]: detail.approvalToken! }));
        void refreshWorkflows();
      }
    };
    window.addEventListener('nova:approval-token-issued', onTokenIssued);
    return () => window.removeEventListener('nova:approval-token-issued', onTokenIssued);
  }, [refreshWorkflows]);

  const activeWorkflow = workflows.find((w) => w.workflowId === activeId) || null;

  // Poll active non-terminal workflows via authenticated GET endpoint
  useEffect(() => {
    if (!activeWorkflow) return;
    if (['COMPLETED', 'FAILED', 'CANCELLED'].includes(activeWorkflow.state)) return;
    const timer = setInterval(() => {
      void refreshWorkflows();
    }, 4000);
    return () => clearInterval(timer);
  }, [activeWorkflow, refreshWorkflows]);

  const upsertWorkflow = (wf: BrowserWorkflowStatus) => {
    setWorkflows((prev) => {
      const rest = prev.filter((item) => item.workflowId !== wf.workflowId);
      return [wf, ...rest];
    });
    setActiveId(wf.workflowId);
  };

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!goal.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const created = await browserWorkflowApi.start(goal.trim());
      upsertWorkflow(created);
      setGoal('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePause = async () => {
    if (!activeWorkflow) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      upsertWorkflow(await browserWorkflowApi.pause(activeWorkflow.workflowId));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleResume = async () => {
    if (!activeWorkflow) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const token = activeWorkflow.pendingApprovalId
        ? issuedApprovalTokens[activeWorkflow.pendingApprovalId] || activeWorkflow.pendingApprovalId
        : undefined;
      upsertWorkflow(await browserWorkflowApi.resume(activeWorkflow.workflowId, token));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!activeWorkflow) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      upsertWorkflow(await browserWorkflowApi.cancel(activeWorkflow.workflowId));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-2xl border border-cyan-500/20 bg-slate-900/70 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center space-x-2.5">
          <Globe className="w-5 h-5 text-cyan-400" />
          <div>
            <h2 className="text-sm font-bold text-slate-100">Browser Automation V2 Workflows</h2>
            <p className="text-[11px] text-slate-400">
              Authenticated Chrome CDP multi-step execution with durable checkpoints & single-use approvals
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refreshWorkflows()}
          disabled={busy}
          className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs flex items-center space-x-1.5 border border-slate-700 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {/* Start Workflow Form */}
      <form onSubmit={handleStart} className="flex flex-col sm:flex-row gap-2">
        <input
          type="text"
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          placeholder="e.g. Navigate to https://example.com and extract pricing"
          className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
        />
        <button
          type="submit"
          disabled={busy || !goal.trim()}
          className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 font-bold text-xs flex items-center justify-center space-x-1.5 cursor-pointer"
        >
          <Play className="w-3.5 h-3.5" />
          <span>Start Workflow</span>
        </button>
      </form>

      {errorMsg && (
        <div className="p-3 rounded-xl bg-rose-950/50 border border-rose-500/30 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      {/* Existing ServerApprovalBanner integration */}
      <SecurityApprovalBanner
        onApprovalTokenIssued={({ approvalId, approvalToken }) => {
          setIssuedApprovalTokens((prev) => ({ ...prev, [approvalId]: approvalToken }));
          void refreshWorkflows();
        }}
      />

      {workflows.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {workflows.slice(0, 6).map((w) => (
            <button
              key={w.workflowId}
              type="button"
              onClick={() => setActiveId(w.workflowId)}
              className={cn(
                'px-3 py-1.5 rounded-lg text-xs border transition-colors cursor-pointer',
                w.workflowId === activeId
                  ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
                  : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:text-slate-200'
              )}
            >
              <span className="font-mono">{w.workflowId}</span> · {w.state}
            </button>
          ))}
        </div>
      )}

      {activeWorkflow && (
        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-mono text-cyan-300">
                {activeWorkflow.workflowId}
                {activeWorkflow.agentPlanId ? (
                  <span className="ml-2 text-slate-400">· Plan {activeWorkflow.agentPlanId}</span>
                ) : null}
              </div>
              <div className="text-sm font-semibold text-slate-100">{activeWorkflow.goal}</div>
            </div>
            <div className="flex items-center space-x-2">
              <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-800 text-cyan-300 border border-slate-700">
                {activeWorkflow.state} · {activeWorkflow.progressPercent}%
              </span>
            </div>
          </div>

          <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-cyan-400 transition-all"
              style={{ width: `${Math.min(100, Math.max(0, activeWorkflow.progressPercent))}%` }}
            />
          </div>

          {activeWorkflow.currentAction && (
            <div className="text-xs text-slate-300">
              <span className="text-slate-500">Current Action:</span> {activeWorkflow.currentAction}
            </div>
          )}

          {activeWorkflow.state === 'AWAITING_APPROVAL' && (
            <div className="p-3 rounded-xl bg-amber-950/40 border border-amber-500/40 text-xs text-amber-200 space-y-1">
              <div className="flex items-center space-x-1.5 font-bold">
                <ShieldAlert className="w-4 h-4 text-amber-400" />
                <span>Approval Required ({activeWorkflow.pendingApprovalId})</span>
              </div>
              {activeWorkflow.pendingActionPreview && (
                <div className="font-mono text-[11px] text-amber-100/90">
                  Preview: {activeWorkflow.pendingActionPreview}
                </div>
              )}
              <div className="text-[11px] text-amber-300/80">
                Approve via the Security Approval banner above, then click Resume.
              </div>
            </div>
          )}

          {activeWorkflow.state === 'AWAITING_AUTH' && (
            <div className="p-3 rounded-xl bg-blue-950/40 border border-blue-500/40 text-xs text-blue-200 flex items-start space-x-2">
              <Lock className="w-4 h-4 text-blue-400 mt-0.5 shrink-0" />
              <div>
                <div className="font-bold">Authentication Required in Chrome</div>
                <div>{activeWorkflow.authPrompt || 'Complete sign-in in Chrome, then click Resume.'}</div>
              </div>
            </div>
          )}

          {activeWorkflow.recoveryExplanation && (
            <div className="p-3 rounded-xl bg-rose-950/40 border border-rose-500/40 text-xs text-rose-200 flex items-start space-x-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 mt-0.5 shrink-0" />
              <div>{activeWorkflow.recoveryExplanation}</div>
            </div>
          )}

          {/* Steps Checklist */}
          <div className="space-y-1.5">
            {activeWorkflow.steps.map((step) => (
              <div
                key={step.step_id}
                className="flex items-center justify-between px-3 py-2 rounded-lg bg-slate-900/80 border border-slate-800 text-xs"
              >
                <div className="flex items-center space-x-2 min-w-0">
                  {step.status === 'completed' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  )}
                  <span className="text-slate-200 truncate">{step.description}</span>
                </div>
                <span className="font-mono text-[10px] text-slate-400 uppercase ml-2">{step.status}</span>
              </div>
            ))}
          </div>

          {/* Workflow Controls */}
          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              onClick={handlePause}
              disabled={busy || !['PENDING', 'RUNNING'].includes(activeWorkflow.state)}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs text-slate-200 flex items-center space-x-1 cursor-pointer"
            >
              <Pause className="w-3.5 h-3.5" />
              <span>Pause</span>
            </button>
            <button
              type="button"
              onClick={handleResume}
              disabled={busy || ['COMPLETED', 'CANCELLED'].includes(activeWorkflow.state)}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs text-white font-semibold flex items-center space-x-1 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Resume</span>
            </button>
            <button
              type="button"
              onClick={handleCancel}
              disabled={busy || ['COMPLETED', 'CANCELLED'].includes(activeWorkflow.state)}
              className="px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-600 disabled:opacity-40 text-xs text-white flex items-center space-x-1 cursor-pointer"
            >
              <XCircle className="w-3.5 h-3.5" />
              <span>Cancel</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default BrowserWorkflowPanel;
