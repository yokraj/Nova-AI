import React, { useEffect, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Bell,
  Bot,
  Brain,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Layers,
  LogOut,
  MessageSquare,
  Monitor,
  Plus,
  Settings,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import redPandaImg from '@/assets/red-panda-core.jpg';
import { conversationApiService } from '@/services/api/conversationApiService';
import { useAuthStore } from '@/stores/useAuthStore';
import { cn } from '@/utils/cn';

interface SidebarProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

interface NavItem {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  exact?: boolean;
}

interface RecentConversation {
  id: string;
  title: string;
}

const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Home / Chat', icon: MessageSquare, exact: true },
  { to: '/computer-control', label: 'Computer Use', icon: Monitor },
  { to: '/agents', label: 'Agents', icon: Bot },
  { to: '/workflows', label: 'Workflows', icon: Layers },
  { to: '/schedules', label: 'Schedules', icon: CalendarClock },
  { to: '/notifications', label: 'Notifications', icon: Bell },
  { to: '/memory', label: 'Memory', icon: Brain },
  { to: '/devices', label: 'Devices', icon: Cpu },
  { to: '/capabilities', label: 'Capabilities', icon: Wrench },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export const Sidebar: React.FC<SidebarProps> = ({
  collapsed,
  onToggleCollapse,
  mobileOpen = false,
  onCloseMobile,
}) => {
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const [recentConversations, setRecentConversations] = useState<RecentConversation[]>([]);

  useEffect(() => {
    let mounted = true;
    async function fetchRecent() {
      try {
        const list = await conversationApiService.listConversations();
        if (mounted && Array.isArray(list)) {
          setRecentConversations(
            list.slice(0, 6).map((c) => ({ id: c.id, title: c.title || 'Untitled Conversation' }))
          );
        }
      } catch {
        // Backend offline or unauthenticated; keep empty rather than injecting mock data
        if (mounted) setRecentConversations([]);
      }
    }
    void fetchRecent();
    return () => {
      mounted = false;
    };
  }, []);

  const handleNewConversation = (isMobile = false) => {
    window.dispatchEvent(new CustomEvent('nova:new-conversation'));
    navigate('/');
    if (isMobile) onCloseMobile?.();
  };

  const handleSelectConversation = (convId: string, isMobile = false) => {
    window.dispatchEvent(new CustomEvent('nova:select-conversation', { detail: { id: convId } }));
    navigate('/');
    if (isMobile) onCloseMobile?.();
  };

  const handleSignOut = async () => {
    try {
      if (window.novaDesktop?.logout) {
        await window.novaDesktop.logout();
      }
    } finally {
      useAuthStore.getState().logout();
      window.dispatchEvent(new CustomEvent('nova:auth-changed'));
      navigate('/auth', { replace: true });
    }
  };

  const renderLinks = (isCollapsed: boolean, isMobile = false) => (
    <nav aria-label="Primary Navigation" className="space-y-1">
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        return (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.exact}
            onClick={isMobile ? onCloseMobile : undefined}
            title={isCollapsed ? item.label : undefined}
            className={({ isActive }) =>
              cn(
                'flex items-center rounded-xl transition-all duration-150 cursor-pointer text-sm',
                isCollapsed ? 'justify-center p-2.5' : 'px-3 py-2 space-x-3',
                isActive
                  ? 'bg-orange-500/15 text-orange-300 border border-orange-500/30 font-medium'
                  : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.04] border border-transparent'
              )
            }
          >
            <Icon className="w-4 h-4 shrink-0" />
            {!isCollapsed && <span className="truncate">{item.label}</span>}
          </NavLink>
        );
      })}
    </nav>
  );

  return (
    <>
      {/* Desktop Collapsible Sidebar */}
      <aside
        className={cn(
          'hidden md:flex flex-col border-r border-white/[0.08] bg-[#0e1017]/95 backdrop-blur-xl transition-all duration-200 shrink-0 h-full select-none',
          collapsed ? 'w-16' : 'w-64'
        )}
      >
        {/* Top Brand + Collapse */}
        <div
          className={cn(
            'p-3 border-b border-white/[0.06] flex items-center',
            collapsed ? 'justify-center' : 'justify-between'
          )}
        >
          {!collapsed && (
            <NavLink to="/" className="flex items-center space-x-2.5 min-w-0">
              <img
                src={redPandaImg}
                alt="Nova Red Panda"
                className="w-8 h-8 rounded-xl object-cover border border-orange-400/40 shrink-0"
              />
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-100 tracking-tight truncate">
                  Nova AI
                </div>
                <div className="text-[11px] text-orange-400/80 truncate">Personal Companion</div>
              </div>
            </NavLink>
          )}
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.06] cursor-pointer"
          >
            {collapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
          </button>
        </div>

        {/* New Conversation Button */}
        <div className="p-3">
          <button
            type="button"
            onClick={() => handleNewConversation(false)}
            className={cn(
              'w-full flex items-center justify-center rounded-xl bg-orange-500 hover:bg-orange-400 text-slate-950 font-semibold text-xs transition-colors cursor-pointer shadow-sm',
              collapsed ? 'p-2.5' : 'px-3 py-2.5 space-x-2'
            )}
            title="New Conversation"
          >
            <Plus className="w-4 h-4 shrink-0" />
            {!collapsed && <span>New Conversation</span>}
          </button>
        </div>

        {/* Scrollable Navigation + Recent Conversations */}
        <div className="flex-1 overflow-y-auto px-2.5 pb-4 space-y-5 no-scrollbar">
          {renderLinks(collapsed, false)}

          {!collapsed && (
            <div className="pt-3 border-t border-white/[0.06] space-y-2">
              <div className="px-2 text-[11px] font-medium text-slate-500 uppercase tracking-wider">
                Recent Conversations
              </div>
              {recentConversations.length === 0 ? (
                <div className="px-2 text-xs text-slate-500">No recent conversations yet.</div>
              ) : (
                <div className="space-y-1">
                  {recentConversations.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => handleSelectConversation(c.id, false)}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs text-slate-400 hover:text-slate-100 hover:bg-white/[0.04] truncate cursor-pointer"
                    >
                      {c.title}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Profile & Settings Footer */}
        <div className="p-3 border-t border-white/[0.06] space-y-1.5">
          <NavLink
            to="/settings"
            className={cn(
              'flex items-center rounded-xl p-1.5 hover:bg-white/[0.04] transition-colors',
              collapsed ? 'justify-center' : 'space-x-2.5'
            )}
          >
            <div className="w-8 h-8 rounded-full bg-white/[0.06] border border-white/10 flex items-center justify-center text-xs font-semibold text-orange-300 shrink-0">
              {(user?.name || 'N').slice(0, 1).toUpperCase()}
            </div>
            {!collapsed && (
              <div className="min-w-0 flex-1">
                <div className="text-xs font-medium text-slate-200 truncate">
                  {user?.name || 'Local User'}
                </div>
                <div className="text-[11px] text-slate-500 truncate">Preferences &amp; Security</div>
              </div>
            )}
          </NavLink>
          {Boolean(window.novaDesktop?.logout) && (
            <button
              type="button"
              onClick={() => void handleSignOut()}
              title="Sign Out"
              aria-label="Sign Out"
              className={cn(
                'w-full flex items-center rounded-xl p-2 text-xs text-slate-400 hover:text-rose-200 hover:bg-rose-500/10 transition-colors cursor-pointer',
                collapsed ? 'justify-center' : 'space-x-2.5 px-2.5'
              )}
            >
              <LogOut className="w-4 h-4 shrink-0" />
              {!collapsed && <span>Sign Out</span>}
            </button>
          )}
        </div>
      </aside>

      {/* Mobile Slide-Over Drawer */}
      <AnimatePresence>
        {mobileOpen && (
          <div className="fixed inset-0 z-50 md:hidden flex">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={onCloseMobile}
              className="fixed inset-0 bg-black/75 backdrop-blur-sm"
            />
            <motion.div
              initial={{ x: -280 }}
              animate={{ x: 0 }}
              exit={{ x: -280 }}
              transition={{ type: 'spring', damping: 26, stiffness: 240 }}
              className="relative w-72 max-w-[85vw] h-full bg-[#0e1017] border-r border-white/[0.08] flex flex-col z-10 p-4 overflow-y-auto"
            >
              <div className="flex items-center justify-between pb-3 mb-3 border-b border-white/[0.08]">
                <div className="flex items-center space-x-2.5">
                  <img
                    src={redPandaImg}
                    alt="Nova Red Panda"
                    className="w-8 h-8 rounded-xl object-cover border border-orange-400/40"
                  />
                  <span className="font-semibold text-sm text-slate-100 flex items-center space-x-1">
                    <span>Nova AI</span>
                    <Sparkles className="w-3.5 h-3.5 text-orange-400" />
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onCloseMobile}
                  aria-label="Close navigation menu"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.06] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <button
                type="button"
                onClick={() => handleNewConversation(true)}
                className="w-full mb-4 flex items-center justify-center space-x-2 px-3 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-400 text-slate-950 font-semibold text-xs cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>New Conversation</span>
              </button>

              {renderLinks(false, true)}
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </>
  );
};

export default Sidebar;
