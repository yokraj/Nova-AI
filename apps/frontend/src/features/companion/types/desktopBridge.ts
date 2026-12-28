export const DEFAULT_COMPANION_SHORTCUT = 'CommandOrControl+Shift+Space';

export interface DesktopShortcutConfig {
  shortcut: string;
  defaultShortcut: string;
  alwaysOnTop: boolean;
  registered: boolean;
}

export interface DesktopShortcutResult {
  ok: boolean;
  shortcut?: string;
  registered?: boolean;
  conflict?: string;
  error?: string;
}

export interface NovaDesktopBridge {
  getShortcutConfig: () => Promise<DesktopShortcutConfig | null>;
  setShortcut: (accelerator: string) => Promise<DesktopShortcutResult>;
  resetShortcut: () => Promise<DesktopShortcutResult>;
  setAlwaysOnTop: (enabled: boolean) => Promise<DesktopShortcutResult & Partial<DesktopShortcutConfig>>;
  onCompanionToggleVisibility: (callback: () => void) => () => void;
  onShortcutConfigChanged: (callback: (config: DesktopShortcutConfig) => void) => () => void;
  startSwarm?: (goal: string) => Promise<{ ok: boolean; runId?: string; error?: string }>;
  cancelSwarm?: (runId?: string) => Promise<{ ok: boolean; error?: string }>;
  respondSwarmApproval?: (payload: {
    runId: string;
    taskId: string;
    argsHash: string;
    approved: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  getSwarmState?: () => Promise<Record<string, unknown>>;
  onSwarmEvent?: (callback: (event: Record<string, unknown>) => void) => () => void;
  onSwarmApprovalRequest?: (callback: (req: Record<string, unknown>) => void) => () => void;
  getAuthStatus?: () => Promise<{ authenticated: boolean; usernameOrEmail?: string }>;
  register?: (payload: {
    email: string;
    username: string;
    password: string;
    displayName?: string;
  }) => Promise<{
    ok: boolean;
    status: { authenticated: boolean; usernameOrEmail?: string };
    error?: string;
  }>;
  login?: (usernameOrEmail: string, password: string) => Promise<{
    ok: boolean;
    status: { authenticated: boolean; usernameOrEmail?: string };
    error?: string;
  }>;
  logout?: () => Promise<{
    ok: boolean;
    status: { authenticated: boolean; usernameOrEmail?: string };
    error?: string;
  }>;
  toggleCompanionPetWindow?: () => Promise<{ ok: boolean; visible: boolean }>;
  setCompanionIgnoreMouse?: (ignore: boolean) => void;
  pushCompanionState?: (payload: { state: string; label?: string }) => void;
  onCompanionStateUpdate?: (
    callback: (payload: { state: string; label?: string }) => void
  ) => () => void;
}

declare global {
  interface Window {
    novaDesktop?: NovaDesktopBridge;
  }
}

const RESERVED_SHORTCUTS: Record<string, string> = {
  'CommandOrControl+C': 'Reserved for Copy',
  'CommandOrControl+V': 'Reserved for Paste',
  'CommandOrControl+X': 'Reserved for Cut',
  'CommandOrControl+Z': 'Reserved for Undo',
  'CommandOrControl+Y': 'Reserved for Redo',
  'CommandOrControl+A': 'Reserved for Select All',
  'CommandOrControl+S': 'Reserved for Save',
  'CommandOrControl+W': 'Reserved for Close Tab/Window',
  'CommandOrControl+T': 'Reserved for New Tab',
  'CommandOrControl+N': 'Reserved for New Window',
  'CommandOrControl+R': 'Reserved for Reload',
  'CommandOrControl+F': 'Reserved for Find',
  'CommandOrControl+L': 'Reserved for Address Bar',
  'CommandOrControl+Tab': 'Reserved for Tab Switching',
  'Alt+Tab': 'Reserved by OS Window Switcher',
  'Alt+F4': 'Reserved by OS Close Window',
  F5: 'Reserved for Reload',
  F11: 'Reserved for Fullscreen',
  F12: 'Reserved for DevTools',
};

export function formatAcceleratorForDisplay(accelerator: string): string {
  const isMac =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform);
  return accelerator
    .split('+')
    .map((part) => {
      if (part === 'CommandOrControl') return isMac ? 'Cmd' : 'Ctrl';
      if (part === 'Super') return isMac ? 'Cmd' : 'Win';
      return part;
    })
    .join(' + ');
}

const CODE_TO_KEY: Record<string, string> = {
  Space: 'Space',
  Tab: 'Tab',
  Enter: 'Enter',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: 'Minus',
  Equal: 'Plus',
  Slash: 'Slash',
  Backquote: 'Backquote',
};

export function keyboardEventToAccelerator(e: KeyboardEvent): string | null {
  const modifierKeys = new Set(['Control', 'Shift', 'Alt', 'Meta']);
  if (modifierKeys.has(e.key)) return null;

  const mods: string[] = [];
  if (e.ctrlKey || e.metaKey) mods.push('CommandOrControl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');

  if (mods.length === 0) return null;

  let key: string | null = null;
  if (e.code in CODE_TO_KEY) {
    key = CODE_TO_KEY[e.code];
  } else if (/^Key([A-Z])$/.test(e.code)) {
    key = e.code.slice(3);
  } else if (/^Digit([0-9])$/.test(e.code)) {
    key = e.code.slice(5);
  } else if (/^F([1-9]|1[0-2])$/.test(e.key)) {
    key = e.key;
  }

  if (!key) return null;
  return [...mods, key].join('+');
}

export function detectClientShortcutConflict(accelerator: string): string | null {
  const parts = accelerator.split('+').filter(Boolean);
  if (parts.length < 2) {
    return 'Shortcut must include at least one modifier (Ctrl/Alt/Shift) and a key.';
  }
  const reason = RESERVED_SHORTCUTS[accelerator];
  if (reason) {
    return `${formatAcceleratorForDisplay(accelerator)} conflicts with a system or browser shortcut (${reason}).`;
  }
  return null;
}

export function matchesAccelerator(e: KeyboardEvent, accelerator: string): boolean {
  const recorded = keyboardEventToAccelerator(e);
  return recorded !== null && recorded === accelerator;
}
