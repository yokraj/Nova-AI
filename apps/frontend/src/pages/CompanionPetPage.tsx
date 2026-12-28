import React, { useEffect } from 'react';
import { RedPanda3DCanvas } from '@/features/companion/components/RedPanda3DCanvas';
import {
  CompanionActivityState,
  useCompanionStore,
} from '@/features/companion/stores/useCompanionStore';

/**
 * Minimal transparent, frameless, always-on-top desktop pet view (#/companion).
 * Renders only the rigged 3D Red Panda (no dashboard chrome or opaque background).
 *
 * Interaction:
 * - Click-through outside the character (hover toggles setIgnoreMouseEvents).
 * - Draggable across the desktop via CSS app-region.
 * - Click the character to toggle between sleeping and idle/wake.
 * - Reacts to real Swarm & voice events streamed from Electron main.
 */
export const CompanionPetPage: React.FC = () => {
  const activityState = useCompanionStore((s) => s.activityState);
  const activeClip = useCompanionStore((s) => s.activeClip);
  const voiceLevel = useCompanionStore((s) => s.voiceLevel);
  const reducedMotion = useCompanionStore((s) => s.reducedMotion);
  const triggerCompanionEvent = useCompanionStore((s) => s.triggerCompanionEvent);

  useEffect(() => {
    const prevHtmlBg = document.documentElement.style.background;
    const prevBodyBg = document.body.style.background;
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';

    const bridge = window.novaDesktop;
    bridge?.setCompanionIgnoreMouse?.(true);

    const unsubState = bridge?.onCompanionStateUpdate?.((payload) => {
      const state = typeof payload?.state === 'string'
        ? (payload.state as CompanionActivityState)
        : 'idle';
      const label = typeof payload?.label === 'string' ? payload.label : '';
      triggerCompanionEvent({
        source: 'websocket',
        state,
        text: label,
      });
    });

    return () => {
      unsubState?.();
      document.documentElement.style.background = prevHtmlBg;
      document.body.style.background = prevBodyBg;
    };
  }, [triggerCompanionEvent]);

  const handleToggleSleep = () => {
    if (activityState === 'sleeping') {
      triggerCompanionEvent({
        source: 'user',
        state: 'wake',
        text: 'Awake and ready',
      });
    } else if (activityState === 'idle') {
      triggerCompanionEvent({
        source: 'user',
        state: 'sleeping',
        text: 'Resting',
      });
    }
  };

  const setIgnoreMouse = (ignore: boolean) => {
    window.novaDesktop?.setCompanionIgnoreMouse?.(ignore);
  };

  return (
    <div
      className="h-screen w-screen bg-transparent overflow-hidden flex items-center justify-center select-none"
      data-companion-state={activityState}
    >
      <div
        className="w-56 h-56 cursor-grab active:cursor-grabbing"
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
        onMouseEnter={() => setIgnoreMouse(false)}
        onMouseLeave={() => setIgnoreMouse(true)}
        onDoubleClick={handleToggleSleep}
        title={`Nova AI (${activityState}) — drag to move, double-click to sleep/wake`}
      >
        <RedPanda3DCanvas
          activeClip={activeClip}
          activityState={activityState}
          voiceLevel={voiceLevel}
          reducedMotion={reducedMotion}
          onClick={handleToggleSleep}
        />
      </div>
    </div>
  );
};

export default CompanionPetPage;
