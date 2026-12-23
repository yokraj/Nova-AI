import React from 'react';
import SchedulePanel from '@/features/missions/components/SchedulePanel';

export const SchedulesPage: React.FC = () => {
  return (
    <div className="space-y-6">
      <div className="border-b border-white/[0.08] pb-4">
        <h1 className="text-xl font-semibold text-slate-100 tracking-tight">Schedules</h1>
        <p className="text-xs text-slate-400 mt-1">
          Persistent recurring and one-time tasks with approval gates and live WebSocket updates.
        </p>
      </div>

      <SchedulePanel />
    </div>
  );
};

export default SchedulesPage;
