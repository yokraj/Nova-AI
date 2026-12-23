import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, CheckCheck, ExternalLink, RefreshCw } from 'lucide-react';
import { useDashboardData } from '@/hooks/useDashboardData';
import { SecurityApprovalBanner } from '@/features/dashboard/components/SecurityApprovalBanner';
import { cn } from '@/utils/cn';

export const NotificationsPage: React.FC = () => {
  const navigate = useNavigate();
  const { data, connectionStatus, refresh, isRefreshing } = useDashboardData();
  const [readIds, setReadIds] = useState<Set<string>>(new Set());

  const notifications = data?.notifications || [];

  const markAsRead = (id: string) => {
    setReadIds((prev) => new Set(prev).add(id));
  };

  const markAllRead = () => {
    setReadIds(new Set(notifications.map((n) => n.id)));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-100 tracking-tight">Notifications</h1>
          <p className="text-xs text-slate-400 mt-1">
            Approval requests, authentication interruptions, task completions, and schedule alerts ({connectionStatus}).
          </p>
        </div>
        <div className="flex items-center space-x-2">
          {notifications.length > 0 && (
            <button
              type="button"
              onClick={markAllRead}
              className="px-3 py-1.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-xs text-slate-200 flex items-center space-x-1.5 cursor-pointer"
            >
              <CheckCheck className="w-3.5 h-3.5 text-emerald-400" />
              <span>Mark all read</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={isRefreshing}
            className="px-3 py-1.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-xs text-slate-200 flex items-center space-x-1.5 cursor-pointer"
          >
            <RefreshCw className={cn('w-3.5 h-3.5', isRefreshing && 'animate-spin')} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Live Pending Approvals */}
      <SecurityApprovalBanner />

      {/* Notifications Feed */}
      {notifications.length === 0 ? (
        <div className="p-8 rounded-2xl bg-white/[0.02] border border-white/[0.06] text-center space-y-2">
          <Bell className="w-6 h-6 text-slate-500 mx-auto" />
          <div className="text-sm font-medium text-slate-300">All caught up</div>
          <p className="text-xs text-slate-500">
            New approval requests, workflow completions, and schedule alerts will appear here.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {notifications.map((item) => {
            const isRead = item.read || readIds.has(item.id);
            return (
              <div
                key={item.id}
                className={cn(
                  'p-4 rounded-2xl border transition-colors flex flex-wrap items-start justify-between gap-3',
                  isRead
                    ? 'bg-white/[0.02] border-white/[0.06] opacity-75'
                    : 'bg-white/[0.04] border-orange-500/30'
                )}
              >
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="flex items-center space-x-2">
                    <span className="text-xs font-semibold text-slate-100">{item.title}</span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/[0.06] text-slate-300 uppercase">
                      {item.type}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400">{item.message}</p>
                  <div className="text-[11px] text-slate-500">{item.timestamp}</div>
                </div>

                <div className="flex items-center space-x-2 shrink-0">
                  {!isRead && (
                    <button
                      type="button"
                      onClick={() => markAsRead(item.id)}
                      className="px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs text-slate-200 cursor-pointer"
                    >
                      Mark read
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => navigate('/schedules')}
                    className="px-2.5 py-1 rounded-lg bg-orange-500/15 hover:bg-orange-500/25 text-orange-300 text-xs flex items-center space-x-1 cursor-pointer"
                  >
                    <span>Inspect</span>
                    <ExternalLink className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default NotificationsPage;
