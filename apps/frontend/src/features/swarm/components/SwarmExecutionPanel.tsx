import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Clock, History, Play, ShieldAlert, Square, XCircle } from 'lucide-react';

interface SanitizedApprovalRequest {
  runId: string;
  taskId: string;
  title: string;
  toolName: string;
  toolArguments: Record<string, unknown>;
  argsHash: string;
  reason: string;
  agentId: string;
  agentName: string;
  expiresAtMs: number;
}

interface SanitizedSwarmEvent {
  sequence?: number;
  eventId: string;
  runId?: string;
  taskId?: string;
  agentId?: string;
  eventType?: string;
  wave?: number;
  status: string;
  message: string;
  timestamp?: string;
  durationSeconds?: number;
  handoffCount?: number;
}

interface HistoryRunSummary {
  runId: string;
  goal: string;
  status: string;
  createdAt: string;
  durationSeconds?: number;
  tasksCompleted: number;
  totalTasks: number;
  summary?: string;
  failureReason?: string;
  recoveryStatus?: string;
}

interface HistoryTaskItem {
  taskId: string;
  title: string;
  assignedAgentId: string;
  toolName?: string;
  state: string;
  errorReason?: string;
  verificationStatus?: string;
  sideEffecting: boolean;
}

interface HistoryRecoveryTask {
  taskId: string;
  decision: string;
  requiresFreshApproval: boolean;
  reason: string;
}

interface HistoryRunDetail extends HistoryRunSummary {
  executionWaves: string[][];
  tasks: HistoryTaskItem[];
  trace: SanitizedSwarmEvent[];
}

interface RecoveryClaimItem {
  runId: string;
  taskId: string;
  claimId: string;
  decision: string;
  status: string;
  claimedAt: string;
  updatedAt: string;
  isStale: boolean;
  outcomeKnown: boolean;
  unresolved: boolean;
  unresolvedReason?: string;
  reconciliationHistory: Array<{
    id: number;
    outcome: string;
    reason: string;
    evidenceRef: string;
    reconciledAt: string;
  }>;
}

export const SwarmExecutionPanel: React.FC = () => {
  const [viewMode, setViewMode] = useState<'live' | 'history'>('live');
  const [goal, setGoal] = useState(
    'Analyze project security, write README, and verify deployment'
  );
  const [running, setRunning] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [events, setEvents] = useState<SanitizedSwarmEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pendingApprovals, setPendingApprovals] = useState<SanitizedApprovalRequest[]>([]);
  const [historyFilter, setHistoryFilter] = useState<string>('ALL');
  const [historyRuns, setHistoryRuns] = useState<HistoryRunSummary[]>([]);
  const [selectedRun, setSelectedRun] = useState<HistoryRunDetail | null>(null);
  const [selectedRecovery, setSelectedRecovery] = useState<HistoryRecoveryTask[]>([]);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [claims, setClaims] = useState<RecoveryClaimItem[]>([]);
  const [reconcilingClaim, setReconcilingClaim] = useState<RecoveryClaimItem | null>(null);
  const [reconcileOutcome, setReconcileOutcome] = useState<
    'CONFIRMED_COMPLETED' | 'CONFIRMED_NOT_EXECUTED' | 'OUTCOME_UNKNOWN'
  >('OUTCOME_UNKNOWN');
  const [reconcileReason, setReconcileReason] = useState('');
  const [reconcileEvidence, setReconcileEvidence] = useState('');
  const [reconcileConfirmed, setReconcileConfirmed] = useState(false);
  const [reconcileMessage, setReconcileMessage] = useState<string | null>(null);
  const handledRef = useRef<Set<string>>(new Set());

  const bridgeAvailable = Boolean(window.novaDesktop?.startSwarm);
  const historyAvailable = Boolean(window.novaDesktop?.listSwarmHistory);

  const loadClaims = async () => {
    if (!window.novaDesktop?.listSwarmRecoveryClaims) return;
    const res = await window.novaDesktop.listSwarmRecoveryClaims({ unresolvedOnly: false });
    if (res?.ok && Array.isArray(res.claims)) {
      setClaims(res.claims as RecoveryClaimItem[]);
    }
  };

  const handleReconcileSubmit = async () => {
    if (!reconcilingClaim || !window.novaDesktop?.reconcileSwarmClaim) return;
    setReconcileMessage(null);
    const res = await window.novaDesktop.reconcileSwarmClaim({
      runId: reconcilingClaim.runId,
      taskId: reconcilingClaim.taskId,
      claimId: reconcilingClaim.claimId,
      expectedStatus: reconcilingClaim.status,
      expectedUpdatedAt: reconcilingClaim.updatedAt,
      outcome: reconcileOutcome,
      reason: reconcileReason,
      evidenceRef: reconcileEvidence,
      confirmed: reconcileConfirmed,
    });
    if (res?.ok) {
      setReconcileMessage(`Claim ${reconcilingClaim.claimId} reconciled as ${String(res.newStatus)}.`);
      setReconcilingClaim(null);
      setReconcileReason('');
      setReconcileEvidence('');
      setReconcileConfirmed(false);
      await loadClaims();
      await loadHistory(historyFilter);
    } else {
      setReconcileMessage(`Reconciliation rejected: ${String(res?.error || 'UNKNOWN')}`);
    }
  };

  const loadHistory = async (statusFilter: string) => {
    if (!window.novaDesktop?.listSwarmHistory) return;
    setHistoryError(null);
    const res = await window.novaDesktop.listSwarmHistory({ limit: 50, status: statusFilter });
    if (res?.ok && Array.isArray(res.runs)) {
      setHistoryRuns(res.runs as HistoryRunSummary[]);
    } else {
      setHistoryRuns([]);
      setHistoryError(typeof res?.error === 'string' ? res.error : 'History unavailable.');
    }
    await loadClaims();
  };

  const openHistoryRun = async (id: string) => {
    if (!window.novaDesktop?.getSwarmHistoryRun) return;
    const res = await window.novaDesktop.getSwarmHistoryRun(id);
    if (res?.ok && res.run) {
      setSelectedRun(res.run as HistoryRunDetail);
      const rec = res.recovery as { tasks?: HistoryRecoveryTask[] } | undefined;
      setSelectedRecovery(Array.isArray(rec?.tasks) ? rec.tasks : []);
    } else {
      setHistoryError(typeof res?.error === 'string' ? res.error : 'Could not load run.');
    }
  };

  useEffect(() => {
    const bridge = window.novaDesktop;
    if (!bridge?.onSwarmEvent || !bridge?.onSwarmApprovalRequest) return;

    let active = true;
    const nowMs = () => Date.now();
    const isValidPending = (req: SanitizedApprovalRequest): boolean => {
      if (!req?.runId || !req?.taskId || !req?.argsHash) return false;
      if (typeof req.expiresAtMs === 'number' && req.expiresAtMs <= nowMs()) return false;
      const key = `${req.runId}:${req.taskId}`;
      return !handledRef.current.has(key);
    };
    const upsertApproval = (req: SanitizedApprovalRequest) => {
      if (!isValidPending(req)) return;
      const key = `${req.runId}:${req.taskId}`;
      setPendingApprovals((prev) => {
        if (prev.some((item) => `${item.runId}:${item.taskId}` === key)) return prev;
        return [...prev, req];
      });
    };

    const toEvent = (payload: Record<string, unknown>): SanitizedSwarmEvent => ({
      sequence: typeof payload.sequence === 'number' ? payload.sequence : undefined,
      eventId: String(payload.eventId || `evt-${Date.now()}`),
      runId: typeof payload.runId === 'string' ? payload.runId : undefined,
      taskId: typeof payload.taskId === 'string' ? payload.taskId : undefined,
      agentId: typeof payload.agentId === 'string' ? payload.agentId : undefined,
      eventType: typeof payload.eventType === 'string' ? payload.eventType : undefined,
      wave: typeof payload.wave === 'number' ? payload.wave : undefined,
      status: String(payload.status || 'INFO'),
      message: String(payload.message || ''),
      timestamp: typeof payload.timestamp === 'string' ? payload.timestamp : undefined,
      durationSeconds: typeof payload.durationSeconds === 'number' ? payload.durationSeconds : undefined,
      handoffCount: typeof payload.handoffCount === 'number' ? payload.handoffCount : undefined,
    });

    const mergeEvents = (prev: SanitizedSwarmEvent[], incoming: SanitizedSwarmEvent[]) => {
      const byId = new Map(prev.map((item) => [item.eventId, item]));
      for (const item of incoming) {
        if (!byId.has(item.eventId)) {
          byId.set(item.eventId, item);
        }
      }
      return Array.from(byId.values()).slice(-200);
    };

    const unsubEvt = bridge.onSwarmEvent((payload) => {
      const ev = toEvent(payload);
      setEvents((prev) => mergeEvents(prev, [ev]));
      if (ev.status === 'COMPLETED' || ev.status === 'FAILED' || ev.status === 'CANCELLED') {
        setRunning(false);
        setPendingApprovals([]);
      }
    });

    const unsubAppr = bridge.onSwarmApprovalRequest((payload) => {
      upsertApproval(payload as unknown as SanitizedApprovalRequest);
    });

    if (typeof bridge.getSwarmState === 'function') {
      void bridge
        .getSwarmState()
        .then((state) => {
          if (!active || !state || state.ok === false) return;
          if (typeof state.runId === 'string') setRunId(state.runId);
          if (typeof state.goal === 'string' && state.goal.trim()) setGoal(state.goal);
          if (Array.isArray(state.trace) && state.trace.length > 0) {
            const hydrated = (state.trace as Array<Record<string, unknown>>).map(toEvent);
            setEvents((prev) => mergeEvents(prev, hydrated));
          }
          const isRunning = state.status === 'RUNNING';
          setRunning(isRunning);
          if (isRunning && Array.isArray(state.pendingApprovals)) {
            const fresh = (state.pendingApprovals as unknown as SanitizedApprovalRequest[]).filter(isValidPending);
            if (fresh.length > 0) {
              setPendingApprovals((prev) => {
                const seen = new Set(prev.map((item) => `${item.runId}:${item.taskId}`));
                const merged = [...prev];
                for (const req of fresh) {
                  const key = `${req.runId}:${req.taskId}`;
                  if (!seen.has(key)) {
                    seen.add(key);
                    merged.push(req);
                  }
                }
                return merged;
              });
            }
          }
        })
        .catch(() => {
          // Fail closed: do not synthesize approval UI on hydration error
        });
    }

    return () => {
      active = false;
      unsubEvt();
      unsubAppr();
    };
  }, []);

  const handleDecision = async (req: SanitizedApprovalRequest, approved: boolean) => {
    const key = `${req.runId}:${req.taskId}`;
    if (handledRef.current.has(key) || !window.novaDesktop?.respondSwarmApproval) return;
    handledRef.current.add(key);

    await window.novaDesktop.respondSwarmApproval({
      runId: req.runId,
      taskId: req.taskId,
      argsHash: req.argsHash,
      approved,
    });
    setPendingApprovals((prev) =>
      prev.filter((item) => !(item.runId === req.runId && item.taskId === req.taskId))
    );
  };

  const handleRun = async () => {
    if (!goal.trim() || running || !window.novaDesktop?.startSwarm) return;
    setRunning(true);
    setError(null);
    setEvents([]);
    setPendingApprovals([]);
    handledRef.current.clear();

    const res = await window.novaDesktop.startSwarm(goal.trim());
    if (res.runId) setRunId(res.runId);
    if (!res.ok) {
      setError(res.error || 'Swarm execution failed to start.');
      setRunning(false);
    }
  };

  const handleCancel = async () => {
    if (!window.novaDesktop?.cancelSwarm) return;
    await window.novaDesktop.cancelSwarm(runId ?? undefined);
    setPendingApprovals([]);
    setRunning(false);
  };

  return (
    <section
      aria-label="Swarm Execution Control"
      className="mt-6 rounded-2xl bg-[#12141c]/90 border border-white/[0.08] p-6 space-y-5"
    >
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h2 className="text-lg font-semibold text-slate-100">
            Multi-Agent Swarm Execution
          </h2>
          <p className="text-xs text-slate-400">
            Trusted Electron main-process runner — no Native Bridge secrets are exposed to the browser renderer
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg bg-white/[0.04] border border-white/[0.08] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setViewMode('live')}
              className={`px-2.5 py-1 rounded-md cursor-pointer ${
                viewMode === 'live' ? 'bg-orange-500/20 text-orange-200' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Live
            </button>
            <button
              type="button"
              onClick={() => {
                setViewMode('history');
                void loadHistory(historyFilter);
              }}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer ${
                viewMode === 'history' ? 'bg-orange-500/20 text-orange-200' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <History className="w-3 h-3" />
              <span>History</span>
            </button>
          </div>
          {running && (
            <button
              type="button"
              onClick={() => void handleCancel()}
              className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-xs text-rose-200 cursor-pointer"
            >
              <Square className="w-3.5 h-3.5" />
              <span>Cancel Swarm</span>
            </button>
          )}
        </div>
      </div>

      {viewMode === 'history' && (
        <div className="space-y-4">
          {!historyAvailable && (
            <div className="px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-400/40 text-xs text-amber-200">
              Persistent history is available inside the Nova Electron desktop app.
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            {['ALL', 'COMPLETED', 'FAILED', 'CANCELLED', 'INTERRUPTED'].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => {
                  setHistoryFilter(st);
                  void loadHistory(st);
                }}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border cursor-pointer ${
                  historyFilter === st
                    ? 'bg-cyan-500/20 border-cyan-400/40 text-cyan-200'
                    : 'bg-white/[0.03] border-white/[0.08] text-slate-400 hover:text-slate-200'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
          {historyError && (
            <div className="px-3.5 py-2 rounded-xl bg-rose-500/10 border border-rose-400/30 text-xs text-rose-200">
              {historyError}
            </div>
          )}
          {historyRuns.length === 0 ? (
            <div className="text-xs text-slate-500 py-4 text-center">No persisted Swarm runs found.</div>
          ) : (
            <div className="space-y-2 max-h-56 overflow-y-auto">
              {historyRuns.map((run) => (
                <button
                  key={run.runId}
                  type="button"
                  onClick={() => void openHistoryRun(run.runId)}
                  className={`w-full text-left rounded-xl p-3 border transition cursor-pointer ${
                    selectedRun?.runId === run.runId
                      ? 'bg-white/[0.07] border-cyan-400/40'
                      : 'bg-white/[0.02] border-white/[0.08] hover:bg-white/[0.05]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-slate-100 font-medium truncate">{run.goal}</span>
                    <span className="px-1.5 py-0.5 rounded bg-white/[0.08] text-[10px] font-mono text-slate-200 shrink-0">
                      {run.status}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-3 text-[11px] text-slate-400 font-mono">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {typeof run.durationSeconds === 'number' ? `${run.durationSeconds.toFixed(2)}s` : '—'}
                    </span>
                    <span>tasks: {run.tasksCompleted}/{run.totalTasks}</span>
                    <span className="truncate">{run.createdAt}</span>
                  </div>
                </button>
              ))}
            </div>
          )}
          {selectedRun && (
            <div className="rounded-xl bg-white/[0.03] border border-white/[0.08] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="text-xs font-medium text-slate-100">
                  Run <code className="text-cyan-300">{selectedRun.runId}</code> — {selectedRun.status}
                </div>
                {selectedRun.executionWaves.length > 0 && (
                  <div className="text-[11px] font-mono text-slate-400">
                    waves: {selectedRun.executionWaves.length}
                  </div>
                )}
              </div>
              {selectedRun.failureReason && (
                <div className="text-xs text-rose-300">Failure: {selectedRun.failureReason}</div>
              )}
              {selectedRun.tasks.length > 0 && (
                <div className="space-y-1.5">
                  {selectedRun.tasks.map((t) => {
                    const rec = selectedRecovery.find((r) => r.taskId === t.taskId);
                    return (
                      <div
                        key={t.taskId}
                        className="rounded-lg bg-[#0b0c10]/70 border border-white/[0.06] px-3 py-2 text-[11px] font-mono flex flex-wrap items-center justify-between gap-2"
                      >
                        <div className="space-x-2">
                          <span className="text-orange-300">{t.taskId}</span>
                          <span className="text-indigo-300">{t.assignedAgentId}</span>
                          {t.toolName && <span className="text-cyan-300">{t.toolName}</span>}
                          <span className="text-slate-300">{t.state}</span>
                          {t.errorReason && <span className="text-rose-300">({t.errorReason})</span>}
                        </div>
                        {rec && (
                          <span
                            title={rec.reason}
                            className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[10px] text-amber-200"
                          >
                            {rec.decision}{rec.requiresFreshApproval ? ' · approval req.' : ''} ({rec.reason})
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {selectedRun.trace.length > 0 && (
                <div className="max-h-44 overflow-y-auto space-y-1 text-[11px] font-mono text-slate-300 border-t border-white/[0.06] pt-2">
                  {selectedRun.trace.map((ev) => (
                    <div key={ev.eventId} className="flex flex-wrap gap-x-2">
                      <span className="text-slate-500">#{ev.sequence}</span>
                      <span className="text-cyan-300">{ev.eventType}</span>
                      {ev.taskId && <span className="text-orange-300">{ev.taskId}</span>}
                      <span className="text-slate-300">{ev.message}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Compact Recovery Management Section */}
          <div className="rounded-xl bg-white/[0.02] border border-white/[0.08] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-200">
                Recovery Claims ({claims.filter((c) => c.unresolved).length} unresolved)
              </h3>
            </div>
            {reconcileMessage && (
              <div className="text-[11px] px-3 py-1.5 rounded-lg bg-white/[0.05] text-cyan-200">
                {reconcileMessage}
              </div>
            )}
            {claims.length === 0 ? (
              <div className="text-[11px] text-slate-500">No recovery claims recorded.</div>
            ) : (
              <div className="space-y-2 max-h-48 overflow-y-auto">
                {claims.map((c) => (
                  <div
                    key={`${c.runId}:${c.taskId}`}
                    className="rounded-lg bg-[#0b0c10]/70 border border-white/[0.06] p-2.5 text-[11px] font-mono space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="space-x-2">
                        <span className="text-cyan-300">{c.runId}</span>
                        <span className="text-orange-300">{c.taskId}</span>
                        <span className="text-slate-400">{c.claimId}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {c.isStale && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 text-[10px]">
                            STALE
                          </span>
                        )}
                        <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-slate-200 text-[10px]">
                          {c.status}
                        </span>
                        <span className="text-[10px] text-slate-400">
                          {c.outcomeKnown ? 'known' : 'unknown'}
                        </span>
                        {c.unresolved && (
                          <button
                            type="button"
                            onClick={() => {
                              setReconcilingClaim(c);
                              setReconcileConfirmed(false);
                              setReconcileMessage(null);
                            }}
                            className="px-2 py-0.5 rounded bg-orange-500/20 border border-orange-400/40 text-orange-200 text-[10px] cursor-pointer"
                          >
                            Reconcile
                          </button>
                        )}
                      </div>
                    </div>
                    {c.unresolvedReason && (
                      <div className="text-slate-400">{c.unresolvedReason}</div>
                    )}
                    {Array.isArray(c.reconciliationHistory) && c.reconciliationHistory.length > 0 && (
                      <div className="pt-1 border-t border-white/[0.06] space-y-0.5 text-[10px] text-slate-400">
                        {c.reconciliationHistory.map((h) => (
                          <div key={h.id}>
                            <span className="text-emerald-300">{h.outcome}</span> — {h.reason} (
                            <span className="text-slate-300">{h.evidenceRef}</span> · {h.reconciledAt})
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
            {reconcilingClaim && (
              <div className="rounded-lg bg-amber-500/10 border border-amber-400/30 p-3 space-y-2 text-xs">
                <div className="font-medium text-amber-200">
                  Manual Reconciliation: {reconcilingClaim.runId} / {reconcilingClaim.taskId}
                </div>
                <select
                  value={reconcileOutcome}
                  onChange={(e) =>
                    setReconcileOutcome(
                      e.target.value as 'CONFIRMED_COMPLETED' | 'CONFIRMED_NOT_EXECUTED' | 'OUTCOME_UNKNOWN'
                    )
                  }
                  className="w-full px-2.5 py-1.5 rounded bg-[#0b0c10] border border-white/[0.12] text-xs text-slate-100"
                >
                  <option value="OUTCOME_UNKNOWN">OUTCOME_UNKNOWN (keep blocked)</option>
                  <option value="CONFIRMED_COMPLETED">CONFIRMED_COMPLETED (verified done, no replay)</option>
                  <option value="CONFIRMED_NOT_EXECUTED">CONFIRMED_NOT_EXECUTED (verified never ran)</option>
                </select>
                <input
                  type="text"
                  value={reconcileReason}
                  onChange={(e) => setReconcileReason(e.target.value)}
                  placeholder="Required reason for reconciliation..."
                  className="w-full px-2.5 py-1.5 rounded bg-[#0b0c10] border border-white/[0.12] text-xs text-slate-100"
                />
                <input
                  type="text"
                  value={reconcileEvidence}
                  onChange={(e) => setReconcileEvidence(e.target.value)}
                  placeholder="Required evidence reference (e.g. log ID, file hash)..."
                  className="w-full px-2.5 py-1.5 rounded bg-[#0b0c10] border border-white/[0.12] text-xs text-slate-100"
                />
                <label className="flex items-center gap-2 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={reconcileConfirmed}
                    onChange={(e) => setReconcileConfirmed(e.target.checked)}
                  />
                  <span>I explicitly confirm this manual reconciliation decision.</span>
                </label>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={!reconcileConfirmed || !reconcileReason.trim() || !reconcileEvidence.trim()}
                    onClick={() => void handleReconcileSubmit()}
                    className="px-3 py-1 rounded bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 disabled:opacity-40 cursor-pointer"
                  >
                    Confirm Reconciliation
                  </button>
                  <button
                    type="button"
                    onClick={() => setReconcilingClaim(null)}
                    className="px-3 py-1 rounded bg-white/[0.06] border border-white/[0.12] text-slate-300 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {viewMode === 'live' && (
      <>

      {!bridgeAvailable && (
        <div className="px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-400/40 text-xs text-amber-200">
          Desktop Runner Required: live Swarm OS execution is disabled in browser-only mode so Native Bridge secrets are never exposed to the renderer.
        </div>
      )}

      <div className="flex gap-3 flex-wrap">
        <input
          type="text"
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          disabled={running || !bridgeAvailable}
          placeholder="Enter a Swarm goal..."
          className="flex-1 min-w-[260px] px-3.5 py-2 rounded-xl bg-[#0b0c10] border border-white/[0.12] text-sm text-slate-100 focus:outline-none focus:border-orange-400/60 disabled:opacity-50"
        />
        <button
          type="button"
          onClick={() => void handleRun()}
          disabled={running || !goal.trim() || !bridgeAvailable}
          className="inline-flex items-center space-x-2 px-4 py-2 rounded-xl bg-orange-500/20 hover:bg-orange-500/30 disabled:opacity-40 border border-orange-400/40 text-sm font-medium text-orange-200 cursor-pointer disabled:cursor-not-allowed"
        >
          <Play className="w-4 h-4" />
          <span>{running ? 'Running…' : 'Start Swarm'}</span>
        </button>
      </div>

      {pendingApprovals.map((req) => (
        <div
          key={`${req.runId}:${req.taskId}`}
          role="alertdialog"
          aria-label={`Approval required for ${req.title}`}
          className="rounded-xl bg-amber-500/10 border border-amber-400/40 p-4 space-y-2.5"
        >
          <div className="flex items-center space-x-2 text-amber-200 text-sm font-medium">
            <ShieldAlert className="w-4 h-4" />
            <span>Approval Required: {req.title}</span>
          </div>
          <div className="text-xs text-slate-300 space-y-1">
            <div><span className="text-slate-400">Agent:</span> {req.agentName}</div>
            <div><span className="text-slate-400">Tool:</span> <code className="text-orange-200">{req.toolName}</code></div>
            <div><span className="text-slate-400">Arguments:</span> <code className="text-cyan-200">{JSON.stringify(req.toolArguments)}</code></div>
            <div><span className="text-slate-400">Reason:</span> {req.reason}</div>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void handleDecision(req, true)}
              className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-xs text-emerald-200 cursor-pointer"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Approve</span>
            </button>
            <button
              type="button"
              onClick={() => void handleDecision(req, false)}
              className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-xs text-rose-200 cursor-pointer"
            >
              <XCircle className="w-3.5 h-3.5" />
              <span>Reject</span>
            </button>
          </div>
        </div>
      ))}

      {error && (
        <div className="px-3.5 py-2.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs text-rose-200">
          {error}
        </div>
      )}

      {events.length > 0 && (
        <div className="rounded-xl bg-white/[0.03] border border-white/[0.08] p-4 space-y-2">
          <div className="flex items-center justify-between text-[11px] text-slate-400 border-b border-white/[0.06] pb-2">
            <span className="font-medium text-slate-300">
              Execution Timeline ({events.length} event{events.length === 1 ? '' : 's'})
            </span>
            <div className="flex items-center gap-3 font-mono">
              {runId && <span>run: {runId}</span>}
              {events[events.length - 1]?.durationSeconds !== undefined && (
                <span>{events[events.length - 1].durationSeconds!.toFixed(2)}s</span>
              )}
              {events[events.length - 1]?.handoffCount !== undefined && (
                <span>handoffs: {events[events.length - 1].handoffCount}</span>
              )}
            </div>
          </div>
          <div className="max-h-56 overflow-y-auto space-y-1.5 text-xs font-mono text-slate-300">
            {events.map((ev) => (
              <div
                key={ev.eventId}
                className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-0.5 border-b border-white/[0.03] last:border-b-0"
              >
                {ev.sequence !== undefined && (
                  <span className="text-[10px] text-slate-500">#{ev.sequence}</span>
                )}
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/[0.06] text-slate-300">
                  {ev.eventType || ev.status}
                </span>
                {ev.wave !== undefined && (
                  <span className="text-[10px] text-cyan-300">W{ev.wave}</span>
                )}
                {ev.taskId && (
                  <span className="text-[10px] text-orange-300">{ev.taskId}</span>
                )}
                {ev.agentId && (
                  <span className="text-[10px] text-indigo-300">{ev.agentId}</span>
                )}
                <span className="text-slate-300 break-words flex-1 min-w-[200px]">
                  {ev.message}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      </>
      )}
    </section>
  );
};
