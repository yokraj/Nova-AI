import React from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { Bell, Menu, PanelLeftOpen, PanelRight, ShieldCheck } from 'lucide-react';
import redPandaImg from '@/assets/red-panda-core.jpg';
import { cn } from '@/utils/cn';

interface TopNavigationProps {
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  rightPanelOpen?: boolean;
  onToggleRightPanel?: () => void;
  onToggleMobileMenu?: () => void;
}

const ROUTE_TITLES: Record<string, string> = {
  '/': 'Nova AI',
  '/chat': 'Nova AI',
  '/computer-control': 'Computer Use',
  '/agents': 'Agents',
  '/workflows': 'Workflows',
  '/schedules': 'Schedules',
  '/mission-control': 'Missions',
  '/notifications': 'Notifications',
  '/memory': 'Memory',
  '/devices': 'Devices',
  '/capabilities': 'Capabilities',
  '/settings': 'Settings',
};

export const TopNavigation: React.FC<TopNavigationProps> = ({
  sidebarCollapsed = false,
  onToggleSidebar,
  rightPanelOpen = false,
  onToggleRightPanel,
  onToggleMobileMenu,
}) => {
  const location = useLocation();
  const pageTitle = ROUTE_TITLES[location.pathname] || 'Nova AI';

  return (
    <header className="h-12 border-b border-white/[0.06] bg-[#212121]/95 px-3 sm:px-4 flex items-center justify-between shrink-0 z-30 select-none">
      <div className="flex items-center space-x-2 min-w-0">
        <button
          type="button"
          onClick={onToggleMobileMenu}
          className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-100 hover:bg-white/[0.06] md:hidden cursor-pointer"
          aria-label="Open navigation menu"
        >
          <Menu className="w-4 h-4" />
        </button>

        {sidebarCollapsed && onToggleSidebar && (
          <button
            type="button"
            onClick={onToggleSidebar}
            className="hidden md:flex p-1.5 rounded-lg text-neutral-400 hover:text-neutral-100 hover:bg-white/[0.06] cursor-pointer"
            aria-label="Expand sidebar"
            title="Expand sidebar"
          >
            <PanelLeftOpen className="w-4 h-4" />
          </button>
        )}

        <NavLink to="/chat" className="flex items-center space-x-2 md:hidden">
          <img
            src={redPandaImg}
            alt="Nova"
            className="w-6 h-6 rounded-full object-cover border border-orange-400/40"
          />
          <span className="text-sm font-medium text-neutral-100">Nova</span>
        </NavLink>

        <span className="text-sm font-semibold text-neutral-200 truncate hidden md:block">
          {pageTitle}
        </span>
      </div>

      <div className="flex items-center space-x-1.5">
        <div className="hidden sm:flex items-center space-x-1.5 px-2.5 py-1 rounded-full bg-white/[0.04] border border-white/[0.07] text-[11px] text-neutral-300">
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
                ? 'bg-white/[0.1] text-orange-300'
                : 'text-neutral-400 hover:text-neutral-100 hover:bg-white/[0.06]'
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
                ? 'bg-white/[0.1] text-orange-300'
                : 'text-neutral-400 hover:text-neutral-100 hover:bg-white/[0.06]'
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
