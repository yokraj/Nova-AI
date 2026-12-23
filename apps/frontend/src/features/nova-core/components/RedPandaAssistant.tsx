import React, { useRef } from 'react';
import {
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
} from 'framer-motion';
import {
  Activity,
  AlertTriangle,
  Brain,
  CheckCircle2,
  Cpu,
  Mic,
  ShieldAlert,
  Sparkles,
  Volume2,
} from 'lucide-react';
import redPandaImg from '@/assets/red-panda-core.jpg';
import { cn } from '@/utils/cn';
import { NovaCoreState } from '../types/novaCore';

interface RedPandaAssistantProps {
  state?: NovaCoreState;
  userName?: string;
  onClick?: () => void;
  className?: string;
  voiceLevel?: number;
  compact?: boolean;
}

interface StateVisualConfig {
  label: string;
  subtext: string;
  accentHex: string;
  ringClass: string;
  badgeClass: string;
  glowShadow: string;
  orbitDuration: number;
  Icon: React.ComponentType<{ className?: string }>;
}

const STATE_CONFIG: Record<NovaCoreState, StateVisualConfig> = {
  IDLE: {
    label: 'Idle',
    subtext: 'Ready to help',
    accentHex: '#f97316',
    ringClass: 'border-orange-400/40',
    badgeClass: 'bg-white/[0.04] border-white/10 text-slate-200',
    glowShadow: '0 0 60px rgba(249, 115, 22, 0.22)',
    orbitDuration: 26,
    Icon: Sparkles,
  },
  SLEEPING: {
    label: 'Standby',
    subtext: 'Listening for "Hey Nova"',
    accentHex: '#fb923c',
    ringClass: 'border-orange-500/30',
    badgeClass: 'bg-white/[0.03] border-white/10 text-slate-300',
    glowShadow: '0 0 45px rgba(249, 115, 22, 0.16)',
    orbitDuration: 32,
    Icon: Sparkles,
  },
  LISTENING: {
    label: 'Listening',
    subtext: 'Listening to your voice...',
    accentHex: '#22d3ee',
    ringClass: 'border-cyan-400/80',
    badgeClass: 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200',
    glowShadow: '0 0 80px rgba(34, 211, 238, 0.42)',
    orbitDuration: 8,
    Icon: Mic,
  },
  TRANSCRIBING: {
    label: 'Listening',
    subtext: 'Transcribing speech locally...',
    accentHex: '#22d3ee',
    ringClass: 'border-cyan-400/75',
    badgeClass: 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200',
    glowShadow: '0 0 75px rgba(34, 211, 238, 0.38)',
    orbitDuration: 7,
    Icon: Mic,
  },
  THINKING: {
    label: 'Thinking',
    subtext: 'Reasoning & planning...',
    accentHex: '#f97316',
    ringClass: 'border-orange-400/80',
    badgeClass: 'bg-orange-500/15 border-orange-400/40 text-orange-200',
    glowShadow: '0 0 80px rgba(249, 115, 22, 0.38)',
    orbitDuration: 6,
    Icon: Brain,
  },
  PLANNING: {
    label: 'Thinking',
    subtext: 'Planning next steps...',
    accentHex: '#fb923c',
    ringClass: 'border-amber-400/75',
    badgeClass: 'bg-orange-500/15 border-orange-400/40 text-orange-200',
    glowShadow: '0 0 75px rgba(249, 115, 22, 0.35)',
    orbitDuration: 7,
    Icon: Brain,
  },
  SPEAKING: {
    label: 'Speaking',
    subtext: 'Speaking response...',
    accentHex: '#22d3ee',
    ringClass: 'border-cyan-300/80',
    badgeClass: 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200',
    glowShadow: '0 0 85px rgba(34, 211, 238, 0.42)',
    orbitDuration: 9,
    Icon: Volume2,
  },
  EXECUTING: {
    label: 'Working',
    subtext: 'Executing task...',
    accentHex: '#f97316',
    ringClass: 'border-orange-400/85',
    badgeClass: 'bg-orange-500/15 border-orange-400/45 text-orange-200',
    glowShadow: '0 0 85px rgba(249, 115, 22, 0.44)',
    orbitDuration: 5,
    Icon: Cpu,
  },
  AWAITING_APPROVAL: {
    label: 'Waiting for Approval',
    subtext: 'Review and approve action to continue',
    accentHex: '#f59e0b',
    ringClass: 'border-amber-400/90',
    badgeClass: 'bg-amber-500/15 border-amber-400/50 text-amber-200',
    glowShadow: '0 0 85px rgba(245, 158, 11, 0.42)',
    orbitDuration: 12,
    Icon: ShieldAlert,
  },
  SUCCESS: {
    label: 'Success',
    subtext: 'Completed',
    accentHex: '#10b981',
    ringClass: 'border-emerald-400/80',
    badgeClass: 'bg-emerald-500/15 border-emerald-400/40 text-emerald-200',
    glowShadow: '0 0 75px rgba(16, 185, 129, 0.4)',
    orbitDuration: 16,
    Icon: CheckCircle2,
  },
  COMPLETED: {
    label: 'Success',
    subtext: 'Completed',
    accentHex: '#10b981',
    ringClass: 'border-emerald-400/80',
    badgeClass: 'bg-emerald-500/15 border-emerald-400/40 text-emerald-200',
    glowShadow: '0 0 75px rgba(16, 185, 129, 0.4)',
    orbitDuration: 16,
    Icon: CheckCircle2,
  },
  ERROR: {
    label: 'Error',
    subtext: 'Action failed or blocked',
    accentHex: '#ef4444',
    ringClass: 'border-rose-500/85',
    badgeClass: 'bg-rose-500/15 border-rose-500/50 text-rose-200',
    glowShadow: '0 0 80px rgba(239, 68, 68, 0.42)',
    orbitDuration: 14,
    Icon: AlertTriangle,
  },
  FAILED: {
    label: 'Error',
    subtext: 'Action failed or blocked',
    accentHex: '#ef4444',
    ringClass: 'border-rose-500/85',
    badgeClass: 'bg-rose-500/15 border-rose-500/50 text-rose-200',
    glowShadow: '0 0 80px rgba(239, 68, 68, 0.42)',
    orbitDuration: 14,
    Icon: AlertTriangle,
  },
  INTERRUPTED: {
    label: 'Interrupted',
    subtext: 'Stopped by user',
    accentHex: '#fb923c',
    ringClass: 'border-orange-400/75',
    badgeClass: 'bg-orange-500/15 border-orange-400/40 text-orange-200',
    glowShadow: '0 0 65px rgba(249, 115, 22, 0.35)',
    orbitDuration: 16,
    Icon: Activity,
  },
};

export const RedPandaAssistant: React.FC<RedPandaAssistantProps> = ({
  state = 'IDLE',
  userName = 'Commander',
  onClick,
  className,
  voiceLevel = 0,
  compact = false,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const shouldReduceMotion = useReducedMotion();
  const cfg = STATE_CONFIG[state] || STATE_CONFIG.IDLE;
  const StateIcon = cfg.Icon;

  // 3D interactive mouse tilt
  const mouseX = useMotionValue(0);
  const mouseY = useMotionValue(0);
  const springX = useSpring(mouseX, { stiffness: 160, damping: 18 });
  const springY = useSpring(mouseY, { stiffness: 160, damping: 18 });
  const rotateY = useTransform(springX, [-0.5, 0.5], [-14, 14]);
  const rotateX = useTransform(springY, [-0.5, 0.5], [14, -14]);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (shouldReduceMotion || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;
    mouseX.set(nx);
    mouseY.set(ny);
  };

  const handleMouseLeave = () => {
    mouseX.set(0);
    mouseY.set(0);
  };

  const getGreeting = () => {
    const hour = new Date().getHours();
    if (hour < 12) return 'Good Morning';
    if (hour < 18) return 'Good Afternoon';
    return 'Good Evening';
  };

  const clampedVoice = Math.min(1, Math.max(0, voiceLevel));
  const stageSize = compact ? 'w-44 h-44 sm:w-52 sm:h-52' : 'w-52 h-52 sm:w-64 sm:h-64';
  const avatarSize = compact ? 'w-36 h-36 sm:w-44 sm:h-44' : 'w-44 h-44 sm:w-52 sm:h-52';

  return (
    <div className={cn('flex flex-col items-center select-none', className)}>
      {!compact && (
        <div className="mb-2 text-center">
          <div className="text-xs font-medium tracking-wide text-slate-400">
            {getGreeting()}, <span className="text-slate-200">{userName}</span>
          </div>
        </div>
      )}

      {/* 3D Perspective Red Panda Stage */}
      <div
        ref={containerRef}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        onClick={onClick}
        style={{ perspective: 1000 }}
        className={cn(
          'relative flex items-center justify-center cursor-pointer group',
          stageSize
        )}
        role="button"
        tabIndex={0}
        aria-label={`Nova Red Panda Assistant (${cfg.label})`}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && onClick) {
            e.preventDefault();
            onClick();
          }
        }}
      >
        {/* Outer Orbiting 3D Telemetry Ring */}
        <motion.div
          animate={shouldReduceMotion ? undefined : { rotate: 360 }}
          transition={{ duration: cfg.orbitDuration, repeat: Infinity, ease: 'linear' }}
          className={cn(
            'absolute inset-0 rounded-full border border-dashed pointer-events-none transition-colors duration-500',
            cfg.ringClass
          )}
        />

        {/* Reactive Listening / Speaking Pulse Ring */}
        <motion.div
          animate={
            shouldReduceMotion
              ? undefined
              : state === 'LISTENING' || state === 'SPEAKING'
                ? { scale: [1, 1.07 + clampedVoice * 0.12, 1], opacity: [0.55, 0.9, 0.55] }
                : { scale: [1, 1.03, 1], opacity: [0.35, 0.6, 0.35] }
          }
          transition={{
            duration: state === 'LISTENING' || state === 'SPEAKING' ? 0.9 : 2.8,
            repeat: Infinity,
            ease: 'easeInOut',
          }}
          style={{ boxShadow: cfg.glowShadow }}
          className={cn(
            'absolute inset-2 rounded-full border-2 pointer-events-none transition-colors duration-500',
            cfg.ringClass
          )}
        />

        {/* 3D Tilting Red Panda Portrait Card */}
        <motion.div
          style={{
            rotateX: shouldReduceMotion ? 0 : rotateX,
            rotateY: shouldReduceMotion ? 0 : rotateY,
            transformStyle: 'preserve-3d',
          }}
          animate={
            shouldReduceMotion
              ? undefined
              : state === 'THINKING' || state === 'PLANNING'
                ? { y: [0, -5, 0], rotateZ: [-1.5, 1.5, -1.5] }
                : state === 'EXECUTING'
                  ? { y: [0, -4, 0], scale: [1, 1.025, 1] }
                  : { y: [0, -4, 0] }
          }
          transition={{ duration: 3.4, repeat: Infinity, ease: 'easeInOut' }}
          whileHover={{ scale: 1.03 }}
          whileTap={{ scale: 0.97 }}
          className={cn(
            'relative rounded-full overflow-hidden border-2 bg-[#02040a] shadow-2xl z-10',
            cfg.ringClass,
            avatarSize
          )}
        >
          <img
            src={redPandaImg}
            alt="Nova 3D Red Panda AI Assistant"
            className="w-full h-full object-cover scale-105"
          />

          {/* Volumetric Cyan/Teal Rim & Specular Overlay */}
          <div
            className="absolute inset-0 pointer-events-none rounded-full"
            style={{
              background:
                'radial-gradient(circle at 30% 22%, rgba(255,255,255,0.14) 0%, transparent 45%), radial-gradient(circle at 75% 80%, rgba(6,182,212,0.22) 0%, transparent 55%)',
            }}
          />

          {/* Speaking / Listening Bottom Audio Bars */}
          {(state === 'SPEAKING' || state === 'LISTENING') && (
            <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-end space-x-1 px-2.5 py-1 rounded-full bg-slate-950/75 border border-cyan-400/40 backdrop-blur-md">
              {[0.5, 1, 0.75, 0.95, 0.6].map((mult, idx) => (
                <motion.span
                  key={idx}
                  animate={{ height: [4, Math.max(8, (10 + clampedVoice * 14) * mult), 4] }}
                  transition={{
                    duration: 0.45 + idx * 0.08,
                    repeat: Infinity,
                    ease: 'easeInOut',
                  }}
                  className="w-1 rounded-full bg-cyan-300"
                />
              ))}
            </div>
          )}
        </motion.div>
      </div>

      {/* State Pill & Subtext */}
      <div className="mt-2.5 flex flex-col items-center space-y-1 text-center">
        <div
          className={cn(
            'inline-flex items-center space-x-1.5 px-3 py-1 rounded-full border text-[11px] font-mono font-bold tracking-wider shadow-lg',
            cfg.badgeClass
          )}
        >
          <StateIcon className="w-3.5 h-3.5" />
          <span>{cfg.label}</span>
        </div>
        {!compact && <p className="text-[11px] text-slate-400 font-mono">{cfg.subtext}</p>}
      </div>
    </div>
  );
};

export default RedPandaAssistant;
