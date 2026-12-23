import React from 'react';
import BrowserWorkflowPanel from '@/features/missions/components/BrowserWorkflowPanel';
import DeviceControlWorkspace from '@/features/device-control/components/DeviceControlWorkspace';
import { SecurityApprovalBanner } from '@/features/dashboard/components/SecurityApprovalBanner';

export const ComputerControlPage: React.FC = () => {
  return (
    <div className="space-y-6">
      <div className="border-b border-white/[0.08] pb-4">
        <h1 className="text-xl font-semibold text-slate-100 tracking-tight">Computer Use</h1>
        <p className="text-xs text-slate-400 mt-1">
          Browser automation, desktop control, live step progress, and approval checkpoints.
        </p>
      </div>

      <SecurityApprovalBanner />

      <BrowserWorkflowPanel />

      <DeviceControlWorkspace />
    </div>
  );
};

export default ComputerControlPage;
