import React from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { Bell, Menu, PanelRight, ShieldCheck } from 'lucide-react';
import redPandaImg from '@/assets/red-panda-core.jpg';
import { cn } from '@/utils/cn';

interface TopNavigationProps {
  rightPanelOpen?: boolean;
  onToggleRightPanel?: () => void;
  onToggleMobileMenu?: () => void;
}

const ROUTE_TITLES: Record<string, string> = {
  '/': 'Home',
  '/chat': 'Conversation',
  '/computer-control': 'Computer Use',
  '/agents': 'Agents',
  '/workflows': 'Workflows',
  '/schedules': 'Schedules',
  '/mission-control': 'Computer Use & Schedules',
  '/notifications': 'Notifications',
  '/memory': 'Memory',
  '/devices': 'Devices',
  '/capabilities': 'Capabilities',
  '/settings': 'Settings',
};

export const TopNavigation: React.FC<TopNavigationProps> = ({
  rightPanelOpen = false,
  onToggleRightPanel,
  onToggleMobileMenu,
}) => {
  const location = useLocation();
  const pageTitle = ROUTE_TITLES[location.pathname] || 'Nova AI';

  return (
    <header className="h-12 border-b border-white/[0.08] bg-[#0b0c10]/90 backdrop-blur-xl px-4 flex items-center justify-between shrink-0 z-30 select-none">
      <div className="flex items-center space-x-3 min-w-0">
        <button
          type="button"
          onClick={onToggleMobileMenu}
          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.06] md:hidden cursor-pointer"
          aria-label="Open navigation menu"
        >
          <Menu className="w-4 h-4" />
        </button>

        <NavLink to="/" className="flex items-center space-x-2 md:hidden">
          <img
            src={redPandaImg}
            alt="Nova"
            className="w-6 h-6 rounded-lg object-cover border border-orange-400/40"
          />
          <span className="text-sm font-semibold text-slate-100">Nova</span>
        </NavLink>

        <h1 className="text-sm font-medium text-slate-200 truncate hidden md:block">{pageTitle}</h1>
      </div>

      <div className="flex items-center space-x-2">
        <div className="hidden sm:flex items-center space-x-1.5 px-2.5 py-1 rounded-full bg-white/[0.04] border border-white/[0.08] text-[11px] text-slate-300">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
          <span>Local-First</span>
        </div>

        <NavLink
          to="/notifications"
          aria-label="Notifications"
          className={({ isActive }) =>
            cn(
              'p-2 rounded-lg transition-colors cursor-pointer',
              isActive
                ? 'bg-orange-500/15 text-orange-300'
                : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.05]'
            )
          }
        >
          <Bell className="w-4 h-4" />
        </NavLink>

        {onToggleRightPanel && (
          <button
            type="button"
            onClick={onToggleRightPanel}
            aria-label="Toggle Context Panel"
            title="Toggle Context Panel"
            className={cn(
              'p-2 rounded-lg transition-colors cursor-pointer',
              rightPanelOpen
                ? 'bg-orange-500/15 text-orange-300'
                : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.05]'
            )}
          >
            <PanelRight className="w-4 h-4" />
          </button>
        )}
      </div>
    </header>
  );
};

export default TopNavigation;
