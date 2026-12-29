import React from 'react';
import { SwarmExecutionPanel } from '@/features/swarm/components/SwarmExecutionPanel';

export const SwarmPage: React.FC = () => {
  return (
    <div className="space-y-6">
      <SwarmExecutionPanel />
    </div>
  );
};

export default SwarmPage;
