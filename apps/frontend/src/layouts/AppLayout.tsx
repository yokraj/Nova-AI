import React, { useState } from 'react';
import { useLocation } from 'react-router-dom';
import TopNavigation from './TopNavigation';
import Sidebar from './Sidebar';
import MainWorkspace from './MainWorkspace';
import RightPanel from './RightPanel';
import { FloatingRedPandaCompanion } from '@/features/companion/components/RedPandaCompanionView';
import { useCompanionEventSync } from '@/features/companion/hooks/useCompanionEventSync';
import { useCompanionShortcutSync } from '@/features/companion/hooks/useCompanionShortcutSync';

export const AppLayout: React.FC = () => {
  const location = useLocation();
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const [rightPanelOpen, setRightPanelOpen] = useState<boolean>(false);

  useCompanionEventSync();
  useCompanionShortcutSync();
  const isHome = location.pathname === '/' || location.pathname === '' || location.pathname === '/chat';

  return (
    <div className="h-screen w-full flex bg-[#212121] text-[#ececec] overflow-hidden font-sans">
      <Sidebar
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((prev) => !prev)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-[#212121]">
        <TopNavigation
          sidebarCollapsed={sidebarCollapsed}
          onToggleSidebar={() => setSidebarCollapsed((prev) => !prev)}
          rightPanelOpen={rightPanelOpen}
          onToggleRightPanel={() => setRightPanelOpen((prev) => !prev)}
          onToggleMobileMenu={() => setMobileMenuOpen(true)}
        />

        <div className="flex-1 flex min-w-0 min-h-0 overflow-hidden relative">
          <MainWorkspace />
          <RightPanel isOpen={rightPanelOpen} onClose={() => setRightPanelOpen(false)} />
          {!isHome && <FloatingRedPandaCompanion />}
        </div>
      </div>
    </div>
  );
};

export default AppLayout;
