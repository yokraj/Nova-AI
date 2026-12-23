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
  const isHome = location.pathname === '/' || location.pathname === '';

  return (
    <div className="h-screen w-full flex flex-col bg-[#0b0c10] text-slate-100 overflow-hidden font-sans nova-ambient-bg">
      {/* Minimal Top Bar */}
      <TopNavigation
        rightPanelOpen={rightPanelOpen}
        onToggleRightPanel={() => setRightPanelOpen((prev) => !prev)}
        onToggleMobileMenu={() => setMobileMenuOpen(true)}
      />

      {/* Main Shell Body */}
      <div className="flex-1 flex min-w-0 min-h-0 overflow-hidden relative">
        <Sidebar
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed((prev) => !prev)}
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />

        <MainWorkspace />

        <RightPanel isOpen={rightPanelOpen} onClose={() => setRightPanelOpen(false)} />

        {!isHome && <FloatingRedPandaCompanion />}
      </div>
    </div>
  );
};

export default AppLayout;
