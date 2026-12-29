import React, { useEffect, useRef, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Bot,
  Brain,
  Cpu,
  Layers,
  LogOut,
  MessageSquare,
  Monitor,
  Network,
  PanelLeftClose,
  Search,
  Settings,
  SquarePen,
  X,
} from 'lucide-react';
import redPandaImg from '@/assets/red-panda-core.jpg';
import {
  conversationApiService,
  type ConversationSearchApiItem,
} from '@/services/api/conversationApiService';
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
  { to: '/chat', label: 'Chat', icon: MessageSquare, exact: true },
  { to: '/agents', label: 'Agents', icon: Bot },
  { to: '/swarm', label: 'Swarm', icon: Network },
  { to: '/workflows', label: 'Workflows', icon: Layers },
  { to: '/computer-control', label: 'Computer Use', icon: Monitor },
  { to: '/memory', label: 'Memory', icon: Brain },
  { to: '/devices', label: 'Devices', icon: Cpu },
  { to: '/settings', label: 'Settings', icon: Settings },
];

const SIDEBAR_PAGE_SIZE = 20;

export const Sidebar: React.FC<SidebarProps> = ({
  collapsed,
  onToggleCollapse,
  mobileOpen = false,
  onCloseMobile,
}) => {
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const [recentConversations, setRecentConversations] = useState<RecentConversation[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ConversationSearchApiItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [hasMoreConversations, setHasMoreConversations] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const searchSeqRef = useRef(0);

  useEffect(() => {
    let mounted = true;
    async function fetchRecent() {
      try {
        const list = await conversationApiService.listConversations(SIDEBAR_PAGE_SIZE, 0);
        if (mounted && Array.isArray(list)) {
          const seen = new Set<string>();
          const unique = list
            .filter((c) => {
              if (!c?.id || seen.has(c.id)) return false;
              seen.add(c.id);
              return true;
            })
            .map((c) => ({ id: c.id, title: c.title || 'New chat' }));
          setRecentConversations(unique);
          setHasMoreConversations(list.length === SIDEBAR_PAGE_SIZE);
        }
      } catch {
        if (mounted) {
          setRecentConversations([]);
          setHasMoreConversations(false);
        }
      }
    }
    void fetchRecent();
    const onUpdated = () => {
      void fetchRecent();
    };
    window.addEventListener('nova:conversations-updated', onUpdated);
    return () => {
      mounted = false;
      window.removeEventListener('nova:conversations-updated', onUpdated);
    };
  }, []);

  const handleLoadMoreConversations = async () => {
    if (loadingMore) return;
    setLoadingMore(true);
    try {
      const nextOffset = recentConversations.length;
      const page = await conversationApiService.listConversations(SIDEBAR_PAGE_SIZE, nextOffset);
      if (Array.isArray(page) && page.length > 0) {
        setRecentConversations((prev) => {
          const seen = new Set(prev.map((c) => c.id));
          const additions = page
            .filter((c) => c?.id && !seen.has(c.id))
            .map((c) => ({ id: c.id, title: c.title || 'New chat' }));
          return [...prev, ...additions];
        });
        setHasMoreConversations(page.length === SIDEBAR_PAGE_SIZE);
      } else {
        setHasMoreConversations(false);
      }
    } finally {
      setLoadingMore(false);
    }
  };

  // Debounced owner-scoped global search across all persisted titles & message contents
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      searchSeqRef.current += 1;
      setSearchResults([]);
      setIsSearching(false);
      return;
    }

    const seq = ++searchSeqRef.current;
    setIsSearching(true);
    const timer = window.setTimeout(() => {
      void conversationApiService
        .searchConversations(q, 20)
        .then((rows) => {
          if (seq !== searchSeqRef.current) return;
          const seen = new Set<string>();
          const unique = rows.filter((r) => {
            if (!r?.id || seen.has(r.id)) return false;
            seen.add(r.id);
            return true;
          });
          setSearchResults(unique);
        })
        .catch(() => {
          if (seq === searchSeqRef.current) setSearchResults([]);
        })
        .finally(() => {
          if (seq === searchSeqRef.current) setIsSearching(false);
        });
    }, 250);

    return () => {
      window.clearTimeout(timer);
    };
  }, [searchQuery]);

  const isSearchActive = searchQuery.trim().length > 0;

  const formatResultDate = (iso: string) => {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return '';
    return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  };

  const handleNewConversation = (isMobile = false) => {
    try {
      sessionStorage.removeItem('nova:pending-select-conversation');
    } catch {
      // Ignore storage access errors
    }
    window.dispatchEvent(new CustomEvent('nova:new-conversation'));
    navigate('/chat');
    if (isMobile) onCloseMobile?.();
  };

  const handleSelectConversation = (convId: string, isMobile = false) => {
    try {
      // Persist target conversation ID (non-sensitive UUID only) so ChatPage receives it even if not yet mounted
      sessionStorage.setItem('nova:pending-select-conversation', convId);
    } catch {
      // Ignore storage access errors
    }
    navigate('/chat');
    window.dispatchEvent(new CustomEvent('nova:select-conversation', { detail: { id: convId } }));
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
    <nav aria-label="Primary Navigation" className="space-y-0.5">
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
                'flex items-center rounded-lg transition-colors cursor-pointer text-[13px]',
                isCollapsed ? 'justify-center p-2' : 'px-2.5 py-2 space-x-2.5',
                isActive
                  ? 'bg-white/[0.08] text-white font-medium'
                  : 'text-neutral-400 hover:text-neutral-100 hover:bg-white/[0.05]'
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
      {/* Desktop Collapsible ChatGPT-Style Sidebar */}
      <aside
        className={cn(
          'hidden md:flex flex-col bg-[#171717] border-r border-white/[0.06] transition-all duration-200 shrink-0 h-full select-none',
          collapsed ? 'w-14' : 'w-[260px]'
        )}
      >
        {/* Top Row: Brand + Collapse */}
        <div
          className={cn(
            'h-12 px-2.5 flex items-center shrink-0',
            collapsed ? 'justify-center' : 'justify-between'
          )}
        >
          {!collapsed && (
            <NavLink to="/chat" className="flex items-center space-x-2 min-w-0 px-1">
              <img
                src={redPandaImg}
                alt="Nova AI"
                className="w-6 h-6 rounded-full object-cover border border-orange-400/40 shrink-0"
              />
              <span className="text-sm font-semibold text-neutral-100 tracking-tight truncate">
                Nova AI
              </span>
            </NavLink>
          )}
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-100 hover:bg-white/[0.06] cursor-pointer"
          >
            <PanelLeftClose className={cn('w-4 h-4 transition-transform', collapsed && 'rotate-180')} />
          </button>
        </div>

        {/* New Chat + Search */}
        <div className="px-2.5 pb-2 space-y-1.5">
          <button
            type="button"
            onClick={() => handleNewConversation(false)}
            title="New chat"
            className={cn(
              'w-full flex items-center rounded-lg text-[13px] font-medium text-neutral-100 hover:bg-white/[0.07] transition-colors cursor-pointer',
              collapsed ? 'justify-center p-2' : 'px-2.5 py-2 space-x-2.5'
            )}
          >
            <SquarePen className="w-4 h-4 text-orange-400 shrink-0" />
            {!collapsed && <span>New chat</span>}
          </button>

          {!collapsed && (
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search chats..."
                className="w-full bg-white/[0.04] hover:bg-white/[0.06] focus:bg-white/[0.07] rounded-lg py-1.5 pl-8 pr-2.5 text-xs text-neutral-200 placeholder-neutral-500 focus:outline-none transition-colors"
              />
            </div>
          )}
        </div>

        {/* Scrollable Nav + Recent History */}
        <div className="flex-1 overflow-y-auto px-2.5 py-2 space-y-4 no-scrollbar">
          {renderLinks(collapsed, false)}

          {!collapsed && (
            <div className="pt-3 border-t border-white/[0.06] space-y-1">
              <div className="px-2.5 pb-1 text-[11px] font-medium text-neutral-500">
                {isSearchActive ? (isSearching ? 'Searching...' : 'Search results') : 'Recent'}
              </div>
              {isSearchActive ? (
                isSearching && searchResults.length === 0 ? (
                  <div className="px-2.5 text-xs text-neutral-500">Searching all chats...</div>
                ) : searchResults.length === 0 ? (
                  <div className="px-2.5 text-xs text-neutral-500">No matching chats</div>
                ) : (
                  searchResults.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => handleSelectConversation(r.id, false)}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.06] cursor-pointer transition-colors space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] text-neutral-200 truncate">{r.title}</span>
                        <span className="text-[10px] text-neutral-500 shrink-0">
                          {formatResultDate(r.updatedAt || r.createdAt)}
                        </span>
                      </div>
                      {r.matchedIn === 'message' && r.snippet && (
                        <div className="text-[11px] text-neutral-500 truncate">{r.snippet}</div>
                      )}
                    </button>
                  ))
                )
              ) : recentConversations.length === 0 ? (
                <div className="px-2.5 text-xs text-neutral-500">No saved chats yet</div>
              ) : (
                <>
                  {recentConversations.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => handleSelectConversation(c.id, false)}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg text-[13px] text-neutral-300 hover:text-white hover:bg-white/[0.06] truncate cursor-pointer transition-colors"
                    >
                      {c.title}
                    </button>
                  ))}
                  {hasMoreConversations && (
                    <button
                      type="button"
                      onClick={() => void handleLoadMoreConversations()}
                      disabled={loadingMore}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs text-neutral-400 hover:text-neutral-100 hover:bg-white/[0.05] cursor-pointer disabled:opacity-50 transition-colors"
                    >
                      {loadingMore ? 'Loading older chats...' : 'Load older chats'}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* User Profile Footer */}
        <div className="p-2.5 border-t border-white/[0.06] space-y-0.5 shrink-0">
          <NavLink
            to="/settings"
            className={cn(
              'flex items-center rounded-lg p-1.5 hover:bg-white/[0.06] transition-colors',
              collapsed ? 'justify-center' : 'space-x-2.5'
            )}
          >
            <div className="w-7 h-7 rounded-full bg-orange-500/20 border border-orange-400/30 flex items-center justify-center text-xs font-semibold text-orange-300 shrink-0">
              {(user?.name || 'N').slice(0, 1).toUpperCase()}
            </div>
            {!collapsed && (
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium text-neutral-200 truncate">
                  {user?.name || 'Local User'}
                </div>
                <div className="text-[11px] text-neutral-500 truncate">Local workspace</div>
              </div>
            )}
          </NavLink>

          {Boolean(window.novaDesktop?.logout) && (
            <button
              type="button"
              onClick={() => void handleSignOut()}
              title="Sign out"
              aria-label="Sign out"
              className={cn(
                'w-full flex items-center rounded-lg p-2 text-[13px] text-neutral-400 hover:text-rose-200 hover:bg-rose-500/10 transition-colors cursor-pointer',
                collapsed ? 'justify-center' : 'space-x-2.5 px-2.5'
              )}
            >
              <LogOut className="w-4 h-4 shrink-0" />
              {!collapsed && <span>Sign out</span>}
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
              className="fixed inset-0 bg-black/70 backdrop-blur-sm"
            />
            <motion.div
              initial={{ x: -280 }}
              animate={{ x: 0 }}
              exit={{ x: -280 }}
              transition={{ type: 'spring', damping: 28, stiffness: 260 }}
              className="relative w-72 max-w-[85vw] h-full bg-[#171717] border-r border-white/[0.08] flex flex-col z-10 p-3 overflow-y-auto"
            >
              <div className="flex items-center justify-between pb-3 mb-2 border-b border-white/[0.06]">
                <div className="flex items-center space-x-2">
                  <img
                    src={redPandaImg}
                    alt="Nova AI"
                    className="w-6 h-6 rounded-full object-cover border border-orange-400/40"
                  />
                  <span className="font-semibold text-sm text-neutral-100">Nova AI</span>
                </div>
                <button
                  type="button"
                  onClick={onCloseMobile}
                  aria-label="Close navigation menu"
                  className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-100 hover:bg-white/[0.06] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <button
                type="button"
                onClick={() => handleNewConversation(true)}
                className="w-full mb-3 flex items-center space-x-2 px-2.5 py-2 rounded-lg text-[13px] font-medium text-neutral-100 hover:bg-white/[0.07] cursor-pointer"
              >
                <SquarePen className="w-4 h-4 text-orange-400" />
                <span>New chat</span>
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
