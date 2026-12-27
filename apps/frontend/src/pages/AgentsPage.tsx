import React from 'react';
import AgentWorkspace from '@/features/agents/components/AgentWorkspace';
import { SwarmExecutionPanel } from '@/features/swarm/components/SwarmExecutionPanel';

export const AgentsPage: React.FC = () => {
  return (
    <div className="space-y-6">
      <AgentWorkspace />
      <SwarmExecutionPanel />
    </div>
  );
};

export default AgentsPage;
