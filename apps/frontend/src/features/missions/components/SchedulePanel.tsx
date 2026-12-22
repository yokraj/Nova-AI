import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarClock,
  Check,
  Edit3,
  Lock,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Wifi,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import { APP_CONFIG } from '@/config/app.config';
import { cn } from '@/utils/cn';
import {
  MissedRunPolicy,
  OverlapPolicy,
  scheduleApi,
  ScheduleEventPayload,
  ScheduleItem,
  ScheduledRunItem,
  ScheduleType,
} from '../api/scheduleApi';

export const SchedulePanel: React.FC = () => {
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [runs, setRuns] = useState<ScheduledRunItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [wsState, setWsState] = useState<'connected' | 'reconnecting' | 'disconnected'>('disconnected');
  const [notifications, setNotifications] = useState<ScheduleEventPayload[]>([]);

  // Create / Edit form state
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [scheduleType, setScheduleType] = useState<ScheduleType>('DAILY');
  const [scheduleExpr, setScheduleExpr] = useState('09:00');
  const [timezone, setTimezone] = useState('UTC');
  const [missedPolicy, setMissedPolicy] = useState<MissedRunPolicy>('SKIP');
  const [overlapPolicy, setOverlapPolicy] = useState<OverlapPolicy>('SKIP_IF_RUNNING');

  const seenEventIdsRef = useRef<Set<string>>(new Set());

  const refreshSchedules = useCallback(async () => {
    try {
      const list = await scheduleApi.list();
      setSchedules(list);
      setSelectedId((prev) => (prev && list.some((s) => s.id === prev) ? prev : list[0]?.id || null));
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshRuns = useCallback(async (scheduleId: string | null) => {
    if (!scheduleId) {
      setRuns([]);
      return;
    }
    try {
      const items = await scheduleApi.listRuns(scheduleId);
      setRuns(items);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refreshSchedules();
  }, [refreshSchedules]);

  useEffect(() => {
    void refreshRuns(selectedId);
  }, [selectedId, refreshRuns]);

  // Real-time user-scoped WebSocket subscription with reconnect resynchronization
  useEffect(() => {
    let isMounted = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      const token = typeof localStorage !== 'undefined' ? localStorage.getItem('nova_auth_token') : null;
      if (!token) {
        if (isMounted) setWsState('disconnected');
        return;
      }
      try {
        ws = new WebSocket(`${APP_CONFIG.wsUrl}?token=${encodeURIComponent(token)}`);
        ws.onopen = () => {
          if (!isMounted) return;
          attempt = 0;
          setWsState('connected');
          // Authoritative resync on initial connect and reconnect
          void refreshSchedules();
          if (selectedId) void refreshRuns(selectedId);
        };
        ws.onmessage = (evt) => {
          if (!isMounted) return;
          try {
            const parsed = JSON.parse(String(evt.data || '{}')) as Partial<ScheduleEventPayload>;
            if (parsed.type === 'schedule_event' && parsed.eventId) {
              if (seenEventIdsRef.current.has(parsed.eventId)) return;
              seenEventIdsRef.current.add(parsed.eventId);
              if (seenEventIdsRef.current.size > 200) {
                const first = seenEventIdsRef.current.values().next().value;
                if (first) seenEventIdsRef.current.delete(first);
              }
              const fullEvt = parsed as ScheduleEventPayload;
              setNotifications((prev) => [fullEvt, ...prev].slice(0, 8));
              void refreshSchedules();
              if (fullEvt.scheduleId === selectedId) {
                void refreshRuns(fullEvt.scheduleId);
              }
            }
          } catch {
            // Ignore non-JSON frames
          }
        };
        ws.onclose = () => {
          if (!isMounted) return;
          setWsState('reconnecting');
          const delayMs = Math.min(15000, 1500 * Math.pow(1.5, attempt));
          attempt += 1;
          reconnectTimer = setTimeout(connect, delayMs);
        };
        ws.onerror = () => {
          ws?.close();
        };
      } catch {
        if (isMounted) setWsState('disconnected');
      }
    };

    connect();
    return () => {
      isMounted = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [refreshSchedules, refreshRuns, selectedId]);

  const selectedSchedule = schedules.find((s) => s.id === selectedId) || null;
  const upcomingSchedules = useMemo(
    () =>
      schedules
        .filter((s) => s.status === 'ACTIVE' && s.nextRunAtUtc)
        .sort((a, b) => Date.parse(a.nextRunAtUtc || '') - Date.parse(b.nextRunAtUtc || '')),
    [schedules]
  );

  const openCreateForm = () => {
    setEditingId(null);
    setName('');
    setGoal('');
    setScheduleType('DAILY');
    setScheduleExpr('09:00');
    setTimezone('UTC');
    setMissedPolicy('SKIP');
    setOverlapPolicy('SKIP_IF_RUNNING');
    setShowForm(true);
  };

  const openEditForm = (s: ScheduleItem) => {
    setEditingId(s.id);
    setName(s.name);
    setGoal(s.goal);
    setScheduleType(s.scheduleType);
    setScheduleExpr(s.scheduleExpr || '');
    setTimezone(s.timezone);
    setMissedPolicy(s.missedRunPolicy);
    setOverlapPolicy(s.overlapPolicy);
    setShowForm(true);
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      if (editingId) {
        const updated = await scheduleApi.update(editingId, {
          name: name.trim(),
          goal: goal.trim(),
          scheduleType,
          scheduleExpr: scheduleExpr.trim() || null,
          timezone: timezone.trim(),
          missedRunPolicy: missedPolicy,
          overlapPolicy,
        });
        setSelectedId(updated.id);
      } else {
        const created = await scheduleApi.create({
          name: name.trim(),
          goal: goal.trim(),
          scheduleType,
          scheduleExpr: scheduleExpr.trim() || null,
          timezone: timezone.trim(),
          missedRunPolicy: missedPolicy,
          overlapPolicy,
        });
        setSelectedId(created.id);
      }
      setShowForm(false);
      await refreshSchedules();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePauseResume = async (s: ScheduleItem) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      if (s.status === 'PAUSED') {
        await scheduleApi.resume(s.id);
      } else {
        await scheduleApi.pause(s.id);
      }
      await refreshSchedules();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCancelSchedule = async (scheduleId: string) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await scheduleApi.cancel(scheduleId);
      setConfirmCancelId(null);
      await refreshSchedules();
      await refreshRuns(scheduleId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleApproveAndResumeRun = async (run: ScheduledRunItem, approved: boolean) => {
    if (!run.approvalId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await scheduleApi.decideApproval(run.approvalId, approved);
      if (approved) {
        await scheduleApi.resumeRun(run.scheduleId, run.id, res.approval_token || run.approvalId);
      } else {
        await scheduleApi.cancelRun(run.scheduleId, run.id);
      }
      await refreshSchedules();
      await refreshRuns(run.scheduleId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleContinueAuthRun = async (run: ScheduledRunItem) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await scheduleApi.resumeRun(run.scheduleId, run.id);
      await refreshSchedules();
      await refreshRuns(run.scheduleId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-2xl border border-indigo-500/20 bg-slate-900/70 p-5 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center space-x-2.5">
          <CalendarClock className="w-5 h-5 text-indigo-400" />
          <div>
            <h2 className="text-sm font-bold text-slate-100">Proactive Task Schedules</h2>
            <p className="text-[11px] text-slate-400">
              Persistent recurring &amp; one-time agent schedules with approval gates &amp; live updates
            </p>
          </div>
        </div>
        <div className="flex items-center space-x-2">
          <span
            className={cn(
              'px-2.5 py-1 rounded-full text-[11px] font-mono flex items-center space-x-1 border',
              wsState === 'connected'
                ? 'bg-emerald-950/50 border-emerald-500/30 text-emerald-300'
                : wsState === 'reconnecting'
                  ? 'bg-amber-950/50 border-amber-500/30 text-amber-300'
                  : 'bg-slate-950 border-slate-700 text-slate-400'
            )}
          >
            {wsState === 'connected' ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
            <span>{wsState}</span>
          </span>
          <button
            type="button"
            onClick={() => {
              void refreshSchedules();
              void refreshRuns(selectedId);
            }}
            disabled={busy}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs flex items-center space-x-1.5 border border-slate-700 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={openCreateForm}
            className="px-3 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-slate-950 font-bold text-xs flex items-center space-x-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Schedule</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-xl bg-rose-950/50 border border-rose-500/30 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      {/* Live Notification Strip */}
      {notifications.length > 0 && (
        <div className="rounded-xl border border-indigo-500/20 bg-slate-950/70 p-3 space-y-1">
          <div className="text-[11px] font-bold text-indigo-300 uppercase tracking-wider">
            Live Schedule Events
          </div>
          {notifications.slice(0, 3).map((ev) => (
            <div key={ev.eventId} className="text-xs text-slate-300 flex items-center justify-between gap-2">
              <span className="truncate">
                <span className="font-mono text-indigo-400">{ev.eventType}</span> · {ev.message || ev.status}
              </span>
              <span className="text-[10px] font-mono text-slate-500 shrink-0">
                {new Date(ev.timestamp).toLocaleTimeString()}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Create / Edit Form */}
      {showForm && (
        <form onSubmit={handleSubmitForm} className="rounded-xl border border-slate-700 bg-slate-950/80 p-4 space-y-3">
          <div className="text-xs font-bold text-slate-200">
            {editingId ? 'Edit Schedule' : 'Create Schedule'}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Schedule name (e.g. Daily Pricing Check)"
              className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
            />
            <input
              type="text"
              required
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              placeholder="IANA Timezone (e.g. UTC, America/New_York)"
              className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
            />
          </div>
          <input
            type="text"
            required
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder="Goal (e.g. navigate to https://example.com and extract pricing)"
            className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
          />
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <select
              value={scheduleType}
              onChange={(e) => setScheduleType(e.target.value as ScheduleType)}
              className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
            >
              <option value="DAILY">DAILY (HH:MM)</option>
              <option value="WEEKLY">WEEKLY (MON,WED@HH:MM)</option>
              <option value="INTERVAL">INTERVAL (seconds)</option>
              <option value="CRON">CRON (5-field)</option>
              <option value="ONCE">ONCE (ISO-8601)</option>
            </select>
            <input
              type="text"
              required
              value={scheduleExpr}
              onChange={(e) => setScheduleExpr(e.target.value)}
              placeholder="Expression (09:00)"
              className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
            />
            <select
              value={missedPolicy}
              onChange={(e) => setMissedPolicy(e.target.value as MissedRunPolicy)}
              className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
            >
              <option value="SKIP">Missed: SKIP</option>
              <option value="RUN_ONCE_CATCHUP">Missed: CATCHUP</option>
              <option value="FAIL">Missed: FAIL</option>
            </select>
            <select
              value={overlapPolicy}
              onChange={(e) => setOverlapPolicy(e.target.value as OverlapPolicy)}
              className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
            >
              <option value="SKIP_IF_RUNNING">Overlap: SKIP</option>
              <option value="QUEUE">Overlap: QUEUE</option>
              <option value="ALLOW">Overlap: ALLOW</option>
            </select>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="px-3 py-1.5 rounded-lg bg-slate-800 text-xs text-slate-300 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-slate-950 font-bold text-xs cursor-pointer"
            >
              {editingId ? 'Save Changes' : 'Create Schedule'}
            </button>
          </div>
        </form>
      )}

      {/* Loading / Empty / Schedule List */}
      {loading ? (
        <div className="text-xs text-slate-400 py-4">Loading schedules...</div>
      ) : schedules.length === 0 ? (
        <div className="text-xs text-slate-400 py-4 rounded-xl border border-dashed border-slate-800 text-center">
          No schedules configured yet. Click &ldquo;New Schedule&rdquo; to automate a recurring or one-time task.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Left: Schedule List + Upcoming */}
          <div className="space-y-3">
            <div className="space-y-2">
              {schedules.map((s) => (
                <div
                  key={s.id}
                  onClick={() => setSelectedId(s.id)}
                  className={cn(
                    'rounded-xl border p-3 cursor-pointer transition-colors space-y-2',
                    s.id === selectedId
                      ? 'border-indigo-400/50 bg-indigo-950/30'
                      : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-100 truncate">{s.name}</div>
                      <div className="text-[11px] font-mono text-slate-400 truncate">
                        {s.scheduleType} ({s.scheduleExpr || '-'}) · {s.timezone}
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-800 text-indigo-300 border border-slate-700 shrink-0">
                      {s.status}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Next Run: {s.nextRunAtUtc ? new Date(s.nextRunAtUtc).toLocaleString() : 'None'}
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-1" onClick={(e) => e.stopPropagation()}>
                    {!['COMPLETED', 'CANCELLED'].includes(s.status) && (
                      <>
                        <button
                          type="button"
                          disabled={busy || Boolean(s.activeRunId)}
                          onClick={() => openEditForm(s)}
                          className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-[11px] text-slate-200 flex items-center space-x-1 cursor-pointer"
                        >
                          <Edit3 className="w-3 h-3" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handlePauseResume(s)}
                          className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 flex items-center space-x-1 cursor-pointer"
                        >
                          {s.status === 'PAUSED' ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                          <span>{s.status === 'PAUSED' ? 'Resume' : 'Pause'}</span>
                        </button>
                        {confirmCancelId === s.id ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleCancelSchedule(s.id)}
                            className="px-2 py-1 rounded bg-rose-600 hover:bg-rose-500 text-[11px] text-white font-bold cursor-pointer"
                          >
                            Confirm Cancel
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setConfirmCancelId(s.id)}
                            className="px-2 py-1 rounded bg-rose-900/60 hover:bg-rose-800 text-[11px] text-rose-200 flex items-center space-x-1 cursor-pointer"
                          >
                            <XCircle className="w-3 h-3" />
                            <span>Cancel</span>
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {upcomingSchedules.length > 0 && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-1.5">
                <div className="text-[11px] font-bold text-slate-400 uppercase">Upcoming Scheduled Runs</div>
                {upcomingSchedules.slice(0, 4).map((u) => (
                  <div key={u.id} className="flex justify-between text-xs text-slate-300">
                    <span className="truncate">{u.name}</span>
                    <span className="font-mono text-[11px] text-indigo-300 shrink-0">
                      {u.nextRunAtUtc ? new Date(u.nextRunAtUtc).toLocaleString() : '-'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Right: Selected Schedule Run History & Execution Details */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-xs font-bold text-slate-200">
                {selectedSchedule ? `Execution History — ${selectedSchedule.name}` : 'Execution History'}
              </div>
              {selectedSchedule && (
                <span className="font-mono text-[10px] text-slate-500">{selectedSchedule.id}</span>
              )}
            </div>

            {runs.length === 0 ? (
              <div className="text-xs text-slate-400 py-4 text-center">No runs recorded for this schedule yet.</div>
            ) : (
              <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
                {runs.map((run) => (
                  <div key={run.id} className="rounded-lg border border-slate-800 bg-slate-900/80 p-3 space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-indigo-300">{run.id}</span>
                      <span className="px-2 py-0.5 rounded bg-slate-800 text-[10px] font-bold text-slate-200">
                        {run.status}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 space-y-0.5 font-mono">
                      <div>Scheduled: {new Date(run.scheduledForUtc).toLocaleString()}</div>
                      {run.agentPlanId && <div>Agent Plan: {run.agentPlanId}</div>}
                      {run.workflowId && <div>Browser Workflow: {run.workflowId}</div>}
                      {run.errorSummary && <div className="text-rose-300">Error: {run.errorSummary}</div>}
                    </div>

                    {run.status === 'AWAITING_APPROVAL' && run.approvalId && (
                      <div className="p-2.5 rounded-lg bg-amber-950/40 border border-amber-500/40 space-y-2">
                        <div className="flex items-center space-x-1.5 text-amber-200 font-bold text-[11px]">
                          <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                          <span>Approval Required ({run.approvalId})</span>
                        </div>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleApproveAndResumeRun(run, true)}
                            className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold flex items-center space-x-1 cursor-pointer"
                          >
                            <Check className="w-3 h-3" />
                            <span>Approve &amp; Resume</span>
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleApproveAndResumeRun(run, false)}
                            className="px-2.5 py-1 rounded bg-rose-700 hover:bg-rose-600 text-white text-[11px] flex items-center space-x-1 cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                            <span>Reject</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {run.status === 'AWAITING_AUTH' && (
                      <div className="p-2.5 rounded-lg bg-blue-950/40 border border-blue-500/40 space-y-2">
                        <div className="flex items-center space-x-1.5 text-blue-200 font-bold text-[11px]">
                          <Lock className="w-3.5 h-3.5 text-blue-400" />
                          <span>Authentication Required in Chrome</span>
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleContinueAuthRun(run)}
                          className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold flex items-center space-x-1 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Continue Workflow</span>
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default SchedulePanel;
