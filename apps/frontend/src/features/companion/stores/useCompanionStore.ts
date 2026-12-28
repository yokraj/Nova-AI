import { create } from 'zustand';
import { DEFAULT_COMPANION_SHORTCUT } from '../types/desktopBridge';

const SHORTCUT_STORAGE_KEY = 'nova_companion_toggle_shortcut';
const ALWAYS_ON_TOP_STORAGE_KEY = 'nova_companion_always_on_top';

function readStoredShortcut(): string {
  try {
    const val = typeof localStorage !== 'undefined' ? localStorage.getItem(SHORTCUT_STORAGE_KEY) : null;
    return val && val.includes('+') ? val : DEFAULT_COMPANION_SHORTCUT;
  } catch {
    return DEFAULT_COMPANION_SHORTCUT;
  }
}

function readStoredAlwaysOnTop(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(ALWAYS_ON_TOP_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export type RedPandaClipName =
  | 'idle_breathing'
  | 'blinking'
  | 'tail_movement'
  | 'listening'
  | 'head_tilting'
  | 'thinking'
  | 'speaking'
  | 'walking'
  | 'examining_researching'
  | 'working_gestures'
  | 'approval_gesture'
  | 'happy_jumping'
  | 'celebration'
  | 'concerned_error'
  | 'return_to_idle';

export type CompanionActivityState =
  | 'idle'
  | 'wake'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'research'
  | 'working'
  | 'walking'
  | 'head_tilt'
  | 'approval_required'
  | 'celebration'
  | 'error'
  | 'sleeping';

export type EventSourceChannel = 'voice' | 'conversation' | 'command' | 'websocket' | 'user';

export interface CompanionNotificationItem {
  id: string;
  title: string;
  state: CompanionActivityState;
  timestamp: number;
}

const STATE_PRIORITY: Record<CompanionActivityState, number> = {
  approval_required: 100,
  error: 95,
  speaking: 85,
  listening: 80,
  wake: 75,
  thinking: 65,
  working: 60,
  research: 60,
  walking: 55,
  head_tilt: 50,
  celebration: 40,
  idle: 10,
  sleeping: 5,
};

export const ACTIVITY_TO_CLIP: Record<CompanionActivityState, RedPandaClipName> = {
  idle: 'idle_breathing',
  wake: 'happy_jumping',
  listening: 'listening',
  thinking: 'thinking',
  speaking: 'speaking',
  research: 'examining_researching',
  working: 'working_gestures',
  walking: 'walking',
  head_tilt: 'head_tilting',
  approval_required: 'approval_gesture',
  celebration: 'celebration',
  error: 'concerned_error',
  sleeping: 'idle_breathing',
};

interface CompanionStore {
  activityState: CompanionActivityState;
  activeClip: RedPandaClipName;
  activityText: string;
  activeSource: EventSourceChannel;
  voiceLevel: number;
  lastUpdatedAt: number;
  activeApprovalId: string | null;
  companionVisible: boolean;
  floatingMinimized: boolean;
  floatingExpanded: boolean;
  reducedMotion: boolean;
  toggleShortcut: string;
  alwaysOnTop: boolean;
  recentEvents: CompanionNotificationItem[];

  setVoiceLevel: (level: number) => void;
  setCompanionVisible: (visible: boolean) => void;
  toggleCompanionVisibility: () => void;
  setFloatingMinimized: (minimized: boolean) => void;
  setFloatingExpanded: (expanded: boolean) => void;
  setReducedMotion: (reduced: boolean) => void;
  setToggleShortcut: (shortcut: string) => void;
  setAlwaysOnTop: (enabled: boolean) => void;
  triggerCompanionEvent: (params: {
    source: EventSourceChannel;
    state: CompanionActivityState;
    text: string;
    approvalId?: string | null;
    timestamp?: number;
    autoResetMs?: number;
  }) => void;
  resetToIdle: (source?: EventSourceChannel) => void;
}

let autoResetTimer: ReturnType<typeof setTimeout> | null = null;

export const useCompanionStore = create<CompanionStore>((set, get) => ({
  activityState: 'idle',
  activeClip: 'idle_breathing',
  activityText: 'Standing by to help',
  activeSource: 'user',
  voiceLevel: 0,
  lastUpdatedAt: 0,
  activeApprovalId: null,
  companionVisible: true,
  floatingMinimized: false,
  floatingExpanded: false,
  reducedMotion:
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  toggleShortcut: readStoredShortcut(),
  alwaysOnTop: readStoredAlwaysOnTop(),
  recentEvents: [],

  setVoiceLevel: (voiceLevel) => set({ voiceLevel }),
  setCompanionVisible: (companionVisible) =>
    set({
      companionVisible,
      ...(companionVisible ? { floatingMinimized: false } : {}),
    }),
  toggleCompanionVisibility: () => {
    const cur = get();
    if (!cur.companionVisible) {
      set({ companionVisible: true, floatingMinimized: false });
    } else if (cur.floatingMinimized) {
      set({ floatingMinimized: false });
    } else {
      set({ companionVisible: false });
    }
  },
  setFloatingMinimized: (floatingMinimized) => set({ floatingMinimized }),
  setFloatingExpanded: (floatingExpanded) => set({ floatingExpanded }),
  setReducedMotion: (reducedMotion) => set({ reducedMotion }),
  setToggleShortcut: (toggleShortcut) => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(SHORTCUT_STORAGE_KEY, toggleShortcut);
      }
    } catch {
      // Ignore storage errors
    }
    set({ toggleShortcut });
  },
  setAlwaysOnTop: (alwaysOnTop) => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(ALWAYS_ON_TOP_STORAGE_KEY, String(alwaysOnTop));
      }
    } catch {
      // Ignore storage errors
    }
    set({ alwaysOnTop });
  },

  triggerCompanionEvent: ({
    source,
    state,
    text,
    approvalId = null,
    timestamp,
    autoResetMs,
  }) => {
    const now = timestamp ?? Date.now();
    const cur = get();

    // Reject stale events older than current state unless clearing to idle
    if (now < cur.lastUpdatedAt && state !== 'idle') {
      return;
    }

    // Priority arbitration: do not let lower-priority background events override active critical/voice states
    if (
      state !== 'idle' &&
      cur.activityState !== 'idle' &&
      cur.activeSource !== source &&
      STATE_PRIORITY[state] < STATE_PRIORITY[cur.activityState]
    ) {
      return;
    }

    if (autoResetTimer) {
      clearTimeout(autoResetTimer);
      autoResetTimer = null;
    }

    const nextClip = ACTIVITY_TO_CLIP[state] || 'idle_breathing';
    const nextEvents =
      state !== 'idle'
        ? [
            { id: `${now}-${state}`, title: text, state, timestamp: now },
            ...cur.recentEvents,
          ].slice(0, 6)
        : cur.recentEvents;

    set({
      activityState: state,
      activeClip: nextClip,
      activityText: text,
      activeSource: source,
      lastUpdatedAt: now,
      activeApprovalId: approvalId ?? (state === 'approval_required' ? cur.activeApprovalId : null),
      recentEvents: nextEvents,
    });

    if (autoResetMs && autoResetMs > 0) {
      autoResetTimer = setTimeout(() => {
        if (get().activityState === state) {
          get().resetToIdle(source);
        }
      }, autoResetMs);
    }
  },

  resetToIdle: (source) => {
    const cur = get();
    if (source && cur.activeSource !== source && cur.activityState === 'approval_required') {
      return;
    }
    if (autoResetTimer) {
      clearTimeout(autoResetTimer);
      autoResetTimer = null;
    }
    set({
      activityState: 'idle',
      activeClip: 'idle_breathing',
      activityText: 'Standing by to help',
      activeApprovalId: null,
      lastUpdatedAt: Date.now(),
    });
  },
}));
