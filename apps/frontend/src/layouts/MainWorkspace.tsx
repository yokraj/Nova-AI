import React from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { motion } from 'framer-motion';
import { cn } from '@/utils/cn';

export const MainWorkspace: React.FC = () => {
  const location = useLocation();
  const isHome = location.pathname === '/' || location.pathname === '' || location.pathname === '/chat';

  return (
    <main className="flex-1 min-w-0 min-h-0 overflow-y-auto overflow-x-hidden relative">
      <motion.div
        key={location.pathname}
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.18, ease: 'easeOut' }}
        className={cn(
          'w-full min-h-full min-w-0',
          !isHome && 'p-4 sm:p-6 max-w-6xl mx-auto'
        )}
      >
        <Outlet />
      </motion.div>
    </main>
  );
};

export default MainWorkspace;
