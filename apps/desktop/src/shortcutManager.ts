import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_COMPANION_SHORTCUT = 'CommandOrControl+Shift+Space';

export interface ShortcutConfig {
  shortcut: string;
  alwaysOnTop: boolean;
}

export interface GlobalShortcutLike {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
  unregisterAll(): void;
  isRegistered(accelerator: string): boolean;
}

export interface ShortcutRegistrationResult {
  ok: boolean;
  shortcut: string;
  registered: boolean;
  conflict?: string;
  error?: string;
}

const RESERVED_SHORTCUTS = new Map<string, string>([
  ['CommandOrControl+C', 'Reserved for Copy'],
  ['CommandOrControl+V', 'Reserved for Paste'],
  ['CommandOrControl+X', 'Reserved for Cut'],
  ['CommandOrControl+Z', 'Reserved for Undo'],
  ['CommandOrControl+Y', 'Reserved for Redo'],
  ['CommandOrControl+A', 'Reserved for Select All'],
  ['CommandOrControl+S', 'Reserved for Save'],
  ['CommandOrControl+W', 'Reserved for Close Tab/Window'],
  ['CommandOrControl+T', 'Reserved for New Tab'],
  ['CommandOrControl+N', 'Reserved for New Window'],
  ['CommandOrControl+R', 'Reserved for Reload'],
  ['CommandOrControl+F', 'Reserved for Find'],
  ['CommandOrControl+L', 'Reserved for Address Bar'],
  ['CommandOrControl+Tab', 'Reserved for Tab Switching'],
  ['Alt+Tab', 'Reserved by OS Window Switcher'],
  ['Alt+F4', 'Reserved by OS Close Window'],
  ['F5', 'Reserved for Reload'],
  ['F11', 'Reserved for Fullscreen'],
  ['F12', 'Reserved for DevTools'],
]);

const MODIFIER_ALIASES = new Map<string, string>([
  ['ctrl', 'CommandOrControl'],
  ['control', 'CommandOrControl'],
  ['cmdorctrl', 'CommandOrControl'],
  ['commandorcontrol', 'CommandOrControl'],
  ['cmd', 'CommandOrControl'],
  ['command', 'CommandOrControl'],
  ['shift', 'Shift'],
  ['alt', 'Alt'],
  ['option', 'Alt'],
  ['super', 'Super'],
  ['meta', 'Super'],
]);

const VALID_KEYS = new Set<string>([
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''),
  ...'0123456789'.split(''),
  'Space',
  'Tab',
  'Enter',
  'Backspace',
  'Delete',
  'Insert',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Up',
  'Down',
  'Left',
  'Right',
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
  'Plus',
  'Minus',
  'Slash',
  'Backquote',
]);

export function normalizeAccelerator(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const parts = raw
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2) return null;

  const mods: string[] = [];
  let key: string | null = null;

  for (const part of parts) {
    const mod = MODIFIER_ALIASES.get(part.toLowerCase());
    if (mod) {
      if (!mods.includes(mod)) mods.push(mod);
      continue;
    }
    if (key !== null) return null; // Only one non-modifier key allowed
    const upper = part.length === 1 ? part.toUpperCase() : part;
    const matched = Array.from(VALID_KEYS).find(
      (k) => k.toLowerCase() === upper.toLowerCase()
    );
    if (!matched) return null;
    key = matched;
  }

  if (!key || mods.length === 0) return null;
  // Canonical modifier order
  const order = ['CommandOrControl', 'Alt', 'Shift', 'Super'];
  mods.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return [...mods, key].join('+');
}

export function detectShortcutConflict(accelerator: string): string | null {
  const normalized = normalizeAccelerator(accelerator);
  if (!normalized) {
    return 'Shortcut must include at least one modifier (Ctrl/Alt/Shift) and a valid key.';
  }
  const reserved = RESERVED_SHORTCUTS.get(normalized);
  if (reserved) {
    return `${normalized} conflicts with a system or browser shortcut (${reserved}).`;
  }
  return null;
}

export class CompanionShortcutManager {
  private currentShortcut: string = DEFAULT_COMPANION_SHORTCUT;
  private alwaysOnTop = false;
  private registered = false;

  constructor(
    private readonly globalShortcut: GlobalShortcutLike,
    private readonly configPath: string,
    private readonly onTrigger: () => void
  ) {}

  loadConfig(): ShortcutConfig {
    try {
      if (fs.existsSync(this.configPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as Partial<ShortcutConfig>;
        const normalized = parsed.shortcut ? normalizeAccelerator(parsed.shortcut) : null;
        if (normalized && !detectShortcutConflict(normalized)) {
          this.currentShortcut = normalized;
        }
        if (typeof parsed.alwaysOnTop === 'boolean') {
          this.alwaysOnTop = parsed.alwaysOnTop;
        }
      }
    } catch {
      // Fall back to defaults on corrupt config
    }
    return this.getConfig();
  }

  saveConfig(): void {
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    fs.writeFileSync(
      this.configPath,
      JSON.stringify(
        { shortcut: this.currentShortcut, alwaysOnTop: this.alwaysOnTop },
        null,
        2
      ),
      'utf-8'
    );
  }

  getConfig(): ShortcutConfig & { defaultShortcut: string; registered: boolean } {
    return {
      shortcut: this.currentShortcut,
      defaultShortcut: DEFAULT_COMPANION_SHORTCUT,
      alwaysOnTop: this.alwaysOnTop,
      registered: this.registered,
    };
  }

  registerCurrent(): ShortcutRegistrationResult {
    this.unregisterCurrent();
    try {
      const ok = this.globalShortcut.register(this.currentShortcut, this.onTrigger);
      this.registered = ok;
      if (!ok) {
        return {
          ok: false,
          shortcut: this.currentShortcut,
          registered: false,
          conflict: `Shortcut ${this.currentShortcut} is already in use by another application.`,
        };
      }
      return { ok: true, shortcut: this.currentShortcut, registered: true };
    } catch (err) {
      this.registered = false;
      return {
        ok: false,
        shortcut: this.currentShortcut,
        registered: false,
        error: err instanceof Error ? err.message : 'Failed to register shortcut',
      };
    }
  }

  setShortcut(rawShortcut: string): ShortcutRegistrationResult {
    const normalized = normalizeAccelerator(rawShortcut);
    if (!normalized) {
      return {
        ok: false,
        shortcut: this.currentShortcut,
        registered: this.registered,
        error: 'Invalid shortcut format. Use modifier + key (e.g. Ctrl+Shift+Space).',
      };
    }
    const conflict = detectShortcutConflict(normalized);
    if (conflict) {
      return {
        ok: false,
        shortcut: this.currentShortcut,
        registered: this.registered,
        conflict,
      };
    }

    const previous = this.currentShortcut;
    this.unregisterCurrent();

    try {
      const ok = this.globalShortcut.register(normalized, this.onTrigger);
      if (!ok) {
        // Roll back to previous shortcut
        this.registered = this.globalShortcut.register(previous, this.onTrigger);
        return {
          ok: false,
          shortcut: previous,
          registered: this.registered,
          conflict: `Shortcut ${normalized} is already registered by another application.`,
        };
      }
      this.currentShortcut = normalized;
      this.registered = true;
      this.saveConfig();
      return { ok: true, shortcut: this.currentShortcut, registered: true };
    } catch (err) {
      this.registered = this.globalShortcut.register(previous, this.onTrigger);
      return {
        ok: false,
        shortcut: previous,
        registered: this.registered,
        error: err instanceof Error ? err.message : 'Failed to register shortcut',
      };
    }
  }

  resetToDefault(): ShortcutRegistrationResult {
    return this.setShortcut(DEFAULT_COMPANION_SHORTCUT);
  }

  setAlwaysOnTop(enabled: boolean): ShortcutConfig & { defaultShortcut: string; registered: boolean } {
    this.alwaysOnTop = Boolean(enabled);
    this.saveConfig();
    return this.getConfig();
  }

  unregisterCurrent(): void {
    if (this.registered) {
      try {
        this.globalShortcut.unregister(this.currentShortcut);
      } catch {
        // Ignore unregister errors on shutdown
      }
      this.registered = false;
    }
  }

  dispose(): void {
    this.unregisterCurrent();
    try {
      this.globalShortcut.unregisterAll();
    } catch {
      // Ignore cleanup errors
    }
  }
}
