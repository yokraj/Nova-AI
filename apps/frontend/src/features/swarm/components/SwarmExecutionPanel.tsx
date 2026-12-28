import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Play, ShieldAlert, Square, XCircle } from 'lucide-react';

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

export const SwarmExecutionPanel: React.FC = () => {
  const [goal, setGoal] = useState(
    'Analyze project security, write README, and verify deployment'
  );
  const [running, setRunning] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [events, setEvents] = useState<SanitizedSwarmEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pendingApprovals, setPendingApprovals] = useState<SanitizedApprovalRequest[]>([]);
  const handledRef = useRef<Set<string>>(new Set());

  const bridgeAvailable = Boolean(window.novaDesktop?.startSwarm);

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
    </section>
  );
};
