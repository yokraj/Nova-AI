import { contextBridge, ipcRenderer } from 'electron';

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

contextBridge.exposeInMainWorld('novaDesktop', {
  getShortcutConfig: (): Promise<DesktopShortcutConfig | null> =>
    ipcRenderer.invoke('nova:shortcut:get-config'),

  setShortcut: (accelerator: string): Promise<DesktopShortcutResult> => {
    if (typeof accelerator !== 'string') {
      return Promise.resolve({ ok: false, error: 'Shortcut must be a string' });
    }
    return ipcRenderer.invoke('nova:shortcut:set', accelerator);
  },

  resetShortcut: (): Promise<DesktopShortcutResult> =>
    ipcRenderer.invoke('nova:shortcut:reset'),

  setAlwaysOnTop: (enabled: boolean): Promise<DesktopShortcutResult & Partial<DesktopShortcutConfig>> => {
    if (typeof enabled !== 'boolean') {
      return Promise.resolve({ ok: false, error: 'alwaysOnTop must be a boolean' });
    }
    return ipcRenderer.invoke('nova:shortcut:set-always-on-top', enabled);
  },

  onCompanionToggleVisibility: (callback: () => void): (() => void) => {
    const listener = () => callback();
    ipcRenderer.on('nova:companion-toggle-visibility', listener);
    return () => {
      ipcRenderer.removeListener('nova:companion-toggle-visibility', listener);
    };
  },

  onShortcutConfigChanged: (
    callback: (config: DesktopShortcutConfig) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, config: DesktopShortcutConfig) => {
      callback(config);
    };
    ipcRenderer.on('nova:shortcut-config-changed', listener);
    return () => {
      ipcRenderer.removeListener('nova:shortcut-config-changed', listener);
    };
  },
});
