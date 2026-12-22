import React from 'react';
import { NovaCoreState } from '../types/novaCore';
import RedPandaAssistant from './RedPandaAssistant';

interface JarvisHolographicCoreProps {
  state?: NovaCoreState;
  userName?: string;
  onClick?: () => void;
  className?: string;
  voiceLevel?: number;
}

export const JarvisHolographicCore: React.FC<JarvisHolographicCoreProps> = ({
  state = 'IDLE',
  userName = 'Commander',
  onClick,
  className,
  voiceLevel = 0,
}) => {
  return (
    <RedPandaAssistant
      state={state}
      userName={userName}
      onClick={onClick}
      className={className}
      voiceLevel={voiceLevel}
    />
  );
};

export default JarvisHolographicCore;
