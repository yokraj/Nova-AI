import React from 'react';
import { VoiceState } from '../types/voice';
import { NovaCoreState } from '@/features/nova-core/types/novaCore';
import RedPandaAssistant from '@/features/nova-core/components/RedPandaAssistant';

interface VoiceOrbProps {
  state: VoiceState;
  onClick?: () => void;
  className?: string;
}

const VOICE_TO_PANDA_STATE: Record<VoiceState, NovaCoreState> = {
  IDLE: 'IDLE',
  LISTENING: 'LISTENING',
  PROCESSING: 'THINKING',
  THINKING: 'THINKING',
  RESPONDING: 'SPEAKING',
  SPEAKING: 'SPEAKING',
  PAUSED: 'SLEEPING',
  STOPPED: 'IDLE',
  ERROR: 'ERROR',
  PERMISSION_REQUIRED: 'AWAITING_APPROVAL',
};

export const VoiceOrb: React.FC<VoiceOrbProps> = ({ state, onClick, className }) => {
  return (
    <RedPandaAssistant
      state={VOICE_TO_PANDA_STATE[state] || 'IDLE'}
      onClick={onClick}
      className={className}
    />
  );
};

export default VoiceOrb;
