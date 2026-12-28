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

  startSwarm: (goal: string): Promise<{ ok: boolean; runId?: string; error?: string }> => {
    if (typeof goal !== 'string') {
      return Promise.resolve({ ok: false, error: 'Goal must be a string' });
    }
    return ipcRenderer.invoke('nova:swarm:start', goal);
  },

  cancelSwarm: (runId?: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('nova:swarm:cancel', runId),

  respondSwarmApproval: (payload: {
    runId: string;
    taskId: string;
    argsHash: string;
    approved: boolean;
  }): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('nova:swarm:approve', payload),

  getSwarmState: (): Promise<Record<string, unknown>> =>
    ipcRenderer.invoke('nova:swarm:get-state'),

  onSwarmEvent: (callback: (event: Record<string, unknown>) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: Record<string, unknown>) => {
      callback(payload);
    };
    ipcRenderer.on('nova:swarm:event', listener);
    return () => {
      ipcRenderer.removeListener('nova:swarm:event', listener);
    };
  },

  onSwarmApprovalRequest: (callback: (req: Record<string, unknown>) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: Record<string, unknown>) => {
      callback(payload);
    };
    ipcRenderer.on('nova:swarm:approval-request', listener);
    return () => {
      ipcRenderer.removeListener('nova:swarm:approval-request', listener);
    };
  },

  getAuthStatus: (): Promise<{ authenticated: boolean; usernameOrEmail?: string }> =>
    ipcRenderer.invoke('nova:auth:status'),

  register: (payload: {
    email: string;
    username: string;
    password: string;
    displayName?: string;
  }): Promise<{
    ok: boolean;
    status: { authenticated: boolean; usernameOrEmail?: string };
    error?: string;
  }> => {
    if (
      !payload ||
      typeof payload.email !== 'string' ||
      typeof payload.username !== 'string' ||
      typeof payload.password !== 'string'
    ) {
      return Promise.resolve({
        ok: false,
        status: { authenticated: false },
        error: 'INVALID_REGISTRATION_INPUT',
      });
    }
    return ipcRenderer.invoke('nova:auth:register', {
      email: payload.email,
      username: payload.username,
      password: payload.password,
      displayName: payload.displayName,
    });
  },

  login: (usernameOrEmail: string, password: string): Promise<{
    ok: boolean;
    status: { authenticated: boolean; usernameOrEmail?: string };
    error?: string;
  }> => {
    if (typeof usernameOrEmail !== 'string' || typeof password !== 'string') {
      return Promise.resolve({
        ok: false,
        status: { authenticated: false },
        error: 'INVALID_CREDENTIALS_INPUT',
      });
    }
    return ipcRenderer.invoke('nova:auth:login', { usernameOrEmail, password });
  },

  logout: (): Promise<{
    ok: boolean;
    status: { authenticated: boolean; usernameOrEmail?: string };
    error?: string;
  }> => ipcRenderer.invoke('nova:auth:logout'),

  toggleCompanionPetWindow: (): Promise<{ ok: boolean; visible: boolean }> =>
    ipcRenderer.invoke('nova:companion:toggle-pet'),

  setCompanionIgnoreMouse: (ignore: boolean): void => {
    if (typeof ignore === 'boolean') {
      ipcRenderer.send('nova:companion:set-ignore-mouse', ignore);
    }
  },

  pushCompanionState: (payload: { state: string; label?: string }): void => {
    if (!payload || typeof payload.state !== 'string') return;
    ipcRenderer.send('nova:companion:push-state', {
      state: payload.state,
      label: typeof payload.label === 'string' ? payload.label.slice(0, 160) : undefined,
    });
  },

  onCompanionStateUpdate: (
    callback: (payload: { state: string; label?: string }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { state: string; label?: string }
    ) => {
      callback(payload);
    };
    ipcRenderer.on('nova:companion:state-update', listener);
    return () => {
      ipcRenderer.removeListener('nova:companion:state-update', listener);
    };
  },
});
