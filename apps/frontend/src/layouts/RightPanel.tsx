import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Activity, Bot, Rocket, X } from 'lucide-react';
import { useDashboardData } from '@/hooks/useDashboardData';
import { SecurityApprovalBanner } from '@/features/dashboard/components/SecurityApprovalBanner';

interface RightPanelProps {
  isOpen: boolean;
  onClose: () => void;
}

export const RightPanel: React.FC<RightPanelProps> = ({ isOpen, onClose }) => {
  const { data, connectionStatus } = useDashboardData();
  const activeAgents = (data?.agents || []).filter((a) => a.status === 'active' || a.status === 'busy');
  const activeMissions = (data?.missions || []).filter((m) => m.status === 'running' || m.status === 'paused');

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.aside
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: 320, opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={{ duration: 0.2, ease: 'easeInOut' }}
          className="hidden lg:flex flex-col border-l border-white/[0.08] bg-[#0e1017]/95 backdrop-blur-xl overflow-y-auto shrink-0 z-20"
        >
          <div className="p-4 space-y-5 w-80">
            <div className="flex items-center justify-between pb-3 border-b border-white/[0.08]">
              <div className="flex items-center space-x-2">
                <Activity className="w-4 h-4 text-orange-400" />
                <h2 className="text-xs font-semibold text-slate-200 uppercase tracking-wider">
                  Live Context
                </h2>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close context panel"
                className="p-1 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.06] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Pending Approvals */}
            <SecurityApprovalBanner />

            {/* Active Tasks / Missions */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span className="flex items-center space-x-1.5 font-medium text-slate-300">
                  <Rocket className="w-3.5 h-3.5 text-orange-400" />
                  <span>Active Tasks</span>
                </span>
                <span className="text-[11px] text-slate-500">{connectionStatus}</span>
              </div>
              {activeMissions.length === 0 ? (
                <div className="p-3 rounded-xl bg-white/[0.02] border border-white/[0.06] text-xs text-slate-500">
                  No active background tasks.
                </div>
              ) : (
                <div className="space-y-2">
                  {activeMissions.slice(0, 4).map((m) => (
                    <div
                      key={m.id}
                      className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.07] space-y-1.5"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-200 truncate">{m.title}</span>
                        <span className="text-[10px] uppercase text-orange-300">{m.status}</span>
                      </div>
                      <div className="w-full h-1 rounded-full bg-white/[0.06] overflow-hidden">
                        <div
                          className="h-full bg-orange-400"
                          style={{ width: `${Math.min(100, Math.max(0, m.progress))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Active Agents */}
            <div className="space-y-2">
              <div className="flex items-center space-x-1.5 text-xs font-medium text-slate-300">
                <Bot className="w-3.5 h-3.5 text-cyan-400" />
                <span>Running Agents</span>
              </div>
              {activeAgents.length === 0 ? (
                <div className="p-3 rounded-xl bg-white/[0.02] border border-white/[0.06] text-xs text-slate-500">
                  All agents standing by.
                </div>
              ) : (
                <div className="space-y-2">
                  {activeAgents.slice(0, 4).map((a) => (
                    <div
                      key={a.id}
                      className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.07] text-xs"
                    >
                      <div className="font-medium text-slate-200">{a.name}</div>
                      <div className="text-[11px] text-slate-400 truncate">{a.currentTask || a.role}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
};

export default RightPanel;
