import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AppWindow, CheckCircle2, Play, RefreshCw, Search, ShieldAlert, Terminal } from 'lucide-react';
import { cn } from '@/utils/cn';

interface InstalledAppItem {
  id: string;
  name: string;
  executablePath?: string;
  publisher?: string;
  source: string;
  isSystem?: boolean;
}

interface RunningProcessItem {
  name: string;
  pid: number;
}

interface ApplicationControlPanelProps {
  onExecuteCommand?: (cmd: string) => void;
  className?: string;
}

export const ApplicationControlPanel: React.FC<ApplicationControlPanelProps> = ({
  className,
}) => {
  const [installedApps, setInstalledApps] = useState<InstalledAppItem[]>([]);
  const [runningProcesses, setRunningProcesses] = useState<RunningProcessItem[]>([]);
  const [activeTab, setActiveTab] = useState<'installed' | 'running'>('installed');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [partialWarning, setPartialWarning] = useState<string | null>(null);
  const [confirmApp, setConfirmApp] = useState<InstalledAppItem | null>(null);
  const [launchingName, setLaunchingName] = useState<string | null>(null);
  const [launchStatus, setLaunchStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const hasDesktopBridge =
    typeof window !== 'undefined' && typeof window.novaDesktop?.listWindowsApps === 'function';

  const loadApps = useCallback(async (forceRefresh = false) => {
    if (!hasDesktopBridge || !window.novaDesktop?.listWindowsApps) {
      setError('Desktop NativeBridge is unavailable in browser mode. Open Nova Desktop to view real Windows applications.');
      return;
    }
    setLoading(true);
    setError(null);
    setPartialWarning(null);
    try {
      const res = await window.novaDesktop.listWindowsApps({ forceRefresh });
      if (!res.ok) {
        setError(res.error || 'Failed to discover Windows applications.');
        setInstalledApps([]);
      } else {
        setInstalledApps(Array.isArray(res.installedApps) ? res.installedApps : []);
        if (res.partial && Array.isArray(res.failedHives) && res.failedHives.length > 0) {
          setPartialWarning(
            `Incomplete registry discovery: ${res.failedHives.join(', ')} could not be queried in time. Showing available verified results.`
          );
        }
      }
      setRunningProcesses(Array.isArray(res.runningProcesses) ? res.runningProcesses : []);
    } catch {
      setError('NativeBridge IPC request failed while discovering Windows applications.');
    } finally {
      setLoading(false);
    }
  }, [hasDesktopBridge]);

  useEffect(() => {
    void loadApps(false);
  }, [loadApps]);

  const filteredInstalled = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return installedApps;
    return installedApps.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        (a.publisher || '').toLowerCase().includes(q) ||
        a.source.toLowerCase().includes(q)
    );
  }, [installedApps, search]);

  const filteredRunning = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return runningProcesses;
    return runningProcesses.filter(
      (p) => p.name.toLowerCase().includes(q) || String(p.pid).includes(q)
    );
  }, [runningProcesses, search]);

  const handleConfirmLaunch = async () => {
    if (!confirmApp || !window.novaDesktop?.launchWindowsApp) return;
    const targetName = confirmApp.name;
    setConfirmApp(null);
    setLaunchingName(targetName);
    setLaunchStatus(null);
    try {
      const res = await window.novaDesktop.launchWindowsApp({
        appName: targetName,
        approved: true,
      });
      if (res.ok) {
        setLaunchStatus({
          ok: true,
          text: `${targetName} launched${res.processId ? ` (PID ${res.processId})` : ''}.`,
        });
        void loadApps(false);
      } else {
        setLaunchStatus({
          ok: false,
          text: `Launch rejected/failed for ${targetName}: ${res.error || 'UNKNOWN_ERROR'}.`,
        });
      }
    } catch {
      setLaunchStatus({
        ok: false,
        text: `Desktop bridge failed while launching ${targetName}.`,
      });
    } finally {
      setLaunchingName(null);
    }
  };

  return (
    <div className={cn('p-5 rounded-3xl bg-slate-950 border border-slate-800 space-y-4 shadow-2xl font-mono text-xs', className)}>
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-3">
        <div className="flex items-center space-x-2 text-cyan-300 font-extrabold">
          <AppWindow className="w-4 h-4 text-cyan-400" />
          <span className="uppercase tracking-wider">Real Windows Applications (NativeBridge)</span>
        </div>
        <div className="flex items-center space-x-2">
          <span className="text-[10px] text-slate-400">
            {installedApps.length} installed • {runningProcesses.length} running
          </span>
          <button
            onClick={() => void loadApps(true)}
            disabled={loading}
            className="px-2.5 py-1 rounded-xl bg-slate-900 hover:bg-slate-800 text-cyan-300 border border-slate-700 text-[10px] flex items-center space-x-1 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={cn('w-3 h-3', loading && 'animate-spin')} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Tabs + Search */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
        <div className="flex items-center space-x-1.5">
          <button
            onClick={() => setActiveTab('installed')}
            className={cn(
              'px-3 py-1.5 rounded-xl border text-[11px] font-bold cursor-pointer transition-all',
              activeTab === 'installed'
                ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
                : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
            )}
          >
            Installed ({installedApps.length})
          </button>
          <button
            onClick={() => setActiveTab('running')}
            className={cn(
              'px-3 py-1.5 rounded-xl border text-[11px] font-bold cursor-pointer transition-all',
              activeTab === 'running'
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
            )}
          >
            Running ({runningProcesses.length})
          </button>
        </div>
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={activeTab === 'installed' ? 'Search installed apps or publisher...' : 'Search process name or PID...'}
            className="w-full bg-slate-900 border border-slate-800 rounded-xl py-1.5 pl-8 pr-3 text-[11px] text-slate-100 placeholder-slate-500 focus:outline-none focus:border-cyan-500/50"
          />
        </div>
      </div>

      {/* Explicit Launch Approval Prompt */}
      {confirmApp && (
        <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-start space-x-2 text-amber-200">
            <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold text-amber-300">Confirm Application Launch</div>
              <div className="text-[11px] font-sans">
                Approve launching <strong>{confirmApp.name}</strong> through NativeBridge? (Validated server-side; no renderer paths trusted.)
              </div>
            </div>
          </div>
          <div className="flex items-center space-x-2 shrink-0">
            <button
              onClick={() => void handleConfirmLaunch()}
              className="px-3 py-1.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 font-bold text-[11px] cursor-pointer"
            >
              Approve & Launch
            </button>
            <button
              onClick={() => setConfirmApp(null)}
              className="px-3 py-1.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/40 font-bold text-[11px] cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Launch Status */}
      {launchStatus && (
        <div
          className={cn(
            'p-3 rounded-xl border text-[11px] flex items-center space-x-2',
            launchStatus.ok
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          )}
        >
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>{launchStatus.text}</span>
        </div>
      )}

      {/* Partial Discovery Warning */}
      {partialWarning && (
        <div className="p-3 rounded-2xl bg-amber-500/10 border border-amber-500/40 text-amber-200 text-[11px] font-sans flex items-center space-x-2">
          <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
          <span>{partialWarning}</span>
        </div>
      )}

      {/* Error State */}
      {error && (
        <div className="p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-[11px] font-sans">
          {error}
        </div>
      )}

      {/* Loading State */}
      {loading && installedApps.length === 0 && runningProcesses.length === 0 && (
        <div className="p-6 text-center text-slate-400">Querying Windows Registry and active processes...</div>
      )}

      {/* Installed Apps List */}
      {!loading && activeTab === 'installed' && !error && (
        filteredInstalled.length === 0 ? (
          <div className="p-6 text-center text-slate-500">No installed applications match your filter.</div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-80 overflow-y-auto pr-1">
            {filteredInstalled.slice(0, 60).map((app) => (
              <div
                key={app.id}
                className="p-3 rounded-2xl bg-slate-900/80 border border-slate-800 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="font-sans font-bold text-slate-100 text-xs truncate">{app.name}</div>
                  <div className="text-[10px] text-slate-400 truncate">
                    {app.publisher || app.source}
                  </div>
                </div>
                <button
                  onClick={() => setConfirmApp(app)}
                  disabled={launchingName === app.name}
                  className="px-2.5 py-1.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-300 border border-cyan-500/40 text-[10px] font-bold transition-all cursor-pointer flex items-center space-x-1 shrink-0 disabled:opacity-50"
                >
                  <Play className="w-3 h-3" />
                  <span>{launchingName === app.name ? 'Launching...' : 'Launch'}</span>
                </button>
              </div>
            ))}
          </div>
        )
      )}

      {/* Running Processes List */}
      {!loading && activeTab === 'running' && !error && (
        filteredRunning.length === 0 ? (
          <div className="p-6 text-center text-slate-500">No running processes match your filter.</div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-80 overflow-y-auto pr-1">
            {filteredRunning.slice(0, 80).map((proc) => (
              <div
                key={`${proc.name}-${proc.pid}`}
                className="p-2.5 rounded-xl bg-slate-900/70 border border-slate-800 flex items-center justify-between gap-2"
              >
                <div className="flex items-center space-x-2 min-w-0">
                  <Terminal className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="font-sans text-slate-100 text-xs truncate">{proc.name}</span>
                </div>
                <span className="text-[10px] text-emerald-400 font-bold shrink-0">PID {proc.pid}</span>
              </div>
            ))}
          </div>
        )
      )}
    </div>
  );
};

export default ApplicationControlPanel;
