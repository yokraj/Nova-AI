import React, { Component, Suspense, lazy, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Bell,
  ChevronDown,
  ChevronUp,
  Minimize2,
  Maximize2,
  Sparkles,
} from 'lucide-react';
import redPandaImg from '@/assets/red-panda-core.jpg';
import {
  CompanionActivityState,
  useCompanionStore,
} from '../stores/useCompanionStore';
import { formatAcceleratorForDisplay } from '../types/desktopBridge';
import { cn } from '@/utils/cn';

const RedPanda3DCanvas = lazy(() => import('./RedPanda3DCanvas'));

function detectWebGL(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

class CanvasErrorBoundary extends Component<
  { fallback: React.ReactNode; children: React.ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) return this.props.fallback;
    return this.props.children;
  }
}

const STATE_BADGE_STYLE: Record<CompanionActivityState, string> = {
  idle: 'bg-white/[0.05] border-white/10 text-slate-300',
  wake: 'bg-orange-500/20 border-orange-400/50 text-orange-200',
  listening: 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200',
  thinking: 'bg-orange-500/20 border-orange-400/50 text-orange-200',
  speaking: 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200',
  research: 'bg-amber-500/20 border-amber-400/50 text-amber-200',
  working: 'bg-orange-500/20 border-orange-400/50 text-orange-200',
  walking: 'bg-white/[0.06] border-white/15 text-slate-200',
  head_tilt: 'bg-amber-500/20 border-amber-400/50 text-amber-200',
  approval_required: 'bg-amber-500/25 border-amber-400/70 text-amber-200',
  celebration: 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200',
  error: 'bg-rose-500/20 border-rose-500/60 text-rose-200',
  sleeping: 'bg-slate-500/15 border-white/10 text-slate-400',
};

const FallbackPandaPortrait: React.FC<{ compact?: boolean }> = ({ compact }) => (
  <div className="w-full h-full flex items-center justify-center">
    <img
      src={redPandaImg}
      alt="Nova Red Panda Companion"
      className={cn(
        'rounded-full object-cover border border-orange-400/40 shadow-lg',
        compact ? 'w-24 h-24' : 'w-44 h-44'
      )}
    />
  </div>
);

export const HomeRedPandaCompanion: React.FC<{
  userName?: string;
  compact?: boolean;
  onClick?: () => void;
}> = ({ userName = 'there', compact = false, onClick }) => {
  const {
    activityState,
    activeClip,
    activityText,
    voiceLevel,
    reducedMotion,
    companionVisible,
    toggleShortcut,
    setCompanionVisible,
  } = useCompanionStore();
  const [webglOk, setWebglOk] = useState(true);

  useEffect(() => {
    setWebglOk(detectWebGL());
  }, []);

  if (!companionVisible) {
    return (
      <div className="w-full flex items-center justify-center py-3">
        <button
          type="button"
          onClick={() => setCompanionVisible(true)}
          className="inline-flex items-center space-x-2 px-3.5 py-1.5 rounded-full bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.1] text-xs text-slate-300 transition-colors cursor-pointer"
        >
          <Sparkles className="w-3.5 h-3.5 text-orange-400" />
          <span>
            Red Panda hidden — press {formatAcceleratorForDisplay(toggleShortcut)} to show
          </span>
        </button>
      </div>
    );
  }

  const getGreeting = () => {
    const h = new Date().getHours();
    if (h < 12) return 'Good Morning';
    if (h < 18) return 'Good Afternoon';
    return 'Good Evening';
  };

  return (
    <div className="flex flex-col items-center w-full select-none">
      {!compact && (
        <div className="text-xs font-medium text-slate-400 mb-1">
          {getGreeting()}, <span className="text-slate-200">{userName}</span>
        </div>
      )}

      {/* Full-Body 3D Red Panda Stage */}
      <div className={cn('relative', compact ? 'w-40 h-32' : 'w-64 h-60 sm:w-72 sm:h-64')}>
        {webglOk ? (
          <CanvasErrorBoundary fallback={<FallbackPandaPortrait compact={compact} />}>
            <Suspense fallback={<FallbackPandaPortrait compact={compact} />}>
              <RedPanda3DCanvas
                activeClip={activeClip}
                activityState={activityState}
                voiceLevel={voiceLevel}
                reducedMotion={reducedMotion}
                compact={compact}
                onClick={onClick}
                onContextLost={() => setWebglOk(false)}
              />
            </Suspense>
          </CanvasErrorBoundary>
        ) : (
          <FallbackPandaPortrait compact={compact} />
        )}
      </div>

      {/* Dynamic Activity Pill */}
      {!compact && (
        <div
          className={cn(
            'mt-1 inline-flex items-center space-x-1.5 px-3 py-1 rounded-full border text-[11px] font-medium',
            STATE_BADGE_STYLE[activityState]
          )}
        >
          <Sparkles className="w-3 h-3" />
          <span>{activityText}</span>
        </div>
      )}
    </div>
  );
};

export const FloatingRedPandaCompanion: React.FC = () => {
  const navigate = useNavigate();
  const {
    activityState,
    activeClip,
    activityText,
    voiceLevel,
    reducedMotion,
    companionVisible,
    floatingMinimized,
    floatingExpanded,
    recentEvents,
    setFloatingMinimized,
    setFloatingExpanded,
  } = useCompanionStore();
  const [webglOk, setWebglOk] = useState(true);

  useEffect(() => {
    setWebglOk(detectWebGL());
  }, []);

  if (!companionVisible) {
    return null;
  }

  if (floatingMinimized) {
    return (
      <button
        type="button"
        onClick={() => setFloatingMinimized(false)}
        aria-label="Restore Nova Red Panda Companion"
        className="fixed bottom-4 right-4 z-30 flex items-center space-x-2 px-3 py-2 rounded-full bg-[#12141c]/95 border border-orange-500/40 shadow-xl text-xs text-slate-200 hover:border-orange-400 cursor-pointer backdrop-blur-xl"
      >
        <img
          src={redPandaImg}
          alt="Nova"
          className="w-6 h-6 rounded-full object-cover border border-orange-400/50"
        />
        <span className="max-w-[140px] truncate">{activityText}</span>
        <Maximize2 className="w-3.5 h-3.5 text-slate-400" />
      </button>
    );
  }

  return (
    <div
      className="fixed bottom-4 right-4 z-30 w-52 rounded-2xl bg-[#12141c]/92 border border-white/[0.1] shadow-2xl backdrop-blur-xl overflow-hidden select-none"
      aria-label="Floating Red Panda Companion"
    >
      {/* Top Bar */}
      <div className="px-3 py-1.5 border-b border-white/[0.07] flex items-center justify-between">
        <span className="text-[11px] font-medium text-slate-300 truncate">Nova Companion</span>
        <div className="flex items-center space-x-1">
          <button
            type="button"
            onClick={() => setFloatingExpanded(!floatingExpanded)}
            aria-label={floatingExpanded ? 'Collapse companion details' : 'Expand companion details'}
            className="p-1 rounded text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            {floatingExpanded ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronUp className="w-3.5 h-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setFloatingMinimized(true)}
            aria-label="Minimize companion"
            className="p-1 rounded text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <Minimize2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Compact Full-Body 3D Canvas */}
      <div className="h-36 w-full relative">
        {webglOk ? (
          <CanvasErrorBoundary fallback={<FallbackPandaPortrait compact />}>
            <Suspense fallback={<FallbackPandaPortrait compact />}>
              <RedPanda3DCanvas
                activeClip={activeClip}
                activityState={activityState}
                voiceLevel={voiceLevel}
                reducedMotion={reducedMotion}
                compact
                onClick={() => setFloatingExpanded(!floatingExpanded)}
                onContextLost={() => setWebglOk(false)}
              />
            </Suspense>
          </CanvasErrorBoundary>
        ) : (
          <FallbackPandaPortrait compact />
        )}
      </div>

      {/* Status Footer */}
      <div className="px-3 py-2 border-t border-white/[0.06] space-y-2">
        <div
          className={cn(
            'px-2 py-1 rounded-lg border text-[11px] truncate text-center',
            STATE_BADGE_STYLE[activityState]
          )}
        >
          {activityText}
        </div>

        {floatingExpanded && (
          <div className="space-y-2 pt-1 border-t border-white/[0.06]">
            {recentEvents.length > 0 && (
              <div className="space-y-1 max-h-24 overflow-y-auto">
                {recentEvents.slice(0, 3).map((ev) => (
                  <div key={ev.id} className="text-[10px] text-slate-400 truncate">
                    • {ev.title}
                  </div>
                ))}
              </div>
            )}
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => navigate('/')}
                className="flex-1 px-2 py-1 rounded-lg bg-orange-500/20 hover:bg-orange-500/30 text-orange-200 text-[11px] cursor-pointer"
              >
                Open Chat
              </button>
              <button
                type="button"
                onClick={() => navigate('/notifications')}
                className="px-2 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 text-[11px] flex items-center cursor-pointer"
                title="Notifications"
              >
                <Bell className="w-3 h-3" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
