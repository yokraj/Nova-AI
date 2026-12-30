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

  listSwarmHistory: (options?: { limit?: number; status?: string }): Promise<Record<string, unknown>> =>
    ipcRenderer.invoke('nova:swarm:list-history', options),

  getSwarmHistoryRun: (runId: string): Promise<Record<string, unknown>> => {
    if (typeof runId !== 'string') {
      return Promise.resolve({ ok: false, error: 'INVALID_RUN_ID' });
    }
    return ipcRenderer.invoke('nova:swarm:get-history-run', runId);
  },

  assessSwarmRecovery: (runId: string): Promise<Record<string, unknown>> => {
    if (typeof runId !== 'string') {
      return Promise.resolve({ ok: false, error: 'INVALID_RUN_ID' });
    }
    return ipcRenderer.invoke('nova:swarm:assess-recovery', runId);
  },

  listSwarmRecoveryClaims: (options?: {
    unresolvedOnly?: boolean;
    staleThresholdMs?: number;
  }): Promise<Record<string, unknown>> =>
    ipcRenderer.invoke('nova:swarm:list-recovery-claims', options),

  reconcileSwarmClaim: (payload: {
    runId: string;
    taskId: string;
    claimId: string;
    expectedStatus: string;
    expectedUpdatedAt: string;
    outcome: 'CONFIRMED_COMPLETED' | 'CONFIRMED_NOT_EXECUTED' | 'OUTCOME_UNKNOWN';
    reason: string;
    evidenceRef: string;
    confirmed: boolean;
  }): Promise<Record<string, unknown>> =>
    ipcRenderer.invoke('nova:swarm:reconcile-claim', payload),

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

  inferenceChat: (payload: {
    prompt: string;
    model?: string;
    messages?: Array<{ role: string; content: string }>;
    conversationId?: string;
    approvalToken?: string;
  }): Promise<{
    ok: boolean;
    status?: number;
    data?: Record<string, unknown>;
    error?: string;
  }> => {
    if (!payload || typeof payload.prompt !== 'string' || !payload.prompt.trim()) {
      return Promise.resolve({ ok: false, status: 400, error: 'INVALID_PROMPT' });
    }
    const safePayload = {
      prompt: payload.prompt,
      model: typeof payload.model === 'string' ? payload.model : undefined,
      messages: Array.isArray(payload.messages)
        ? payload.messages
            .filter(
              (m): m is { role: string; content: string } =>
                Boolean(m) && typeof m.role === 'string' && typeof m.content === 'string'
            )
            .map((m) => ({ role: m.role, content: m.content }))
        : undefined,
      conversationId: typeof payload.conversationId === 'string' ? payload.conversationId : undefined,
      approvalToken: typeof payload.approvalToken === 'string' ? payload.approvalToken : undefined,
    };
    return ipcRenderer.invoke('nova:inference:chat', safePayload).catch((err: unknown) => {
      const rawMsg = err instanceof Error ? err.message : '';
      const code = rawMsg.includes('No handler registered')
        ? 'IPC_HANDLER_MISSING'
        : 'IPC_INVOKE_FAILED';
      return { ok: false, status: 500, error: code };
    });
  },

  startInferenceStream: (payload: {
    streamId?: string;
    prompt: string;
    model?: string;
    messages?: Array<{ role: string; content: string }>;
    conversationId?: string;
    approvalToken?: string;
  }): Promise<{
    ok: boolean;
    status?: number;
    streamId?: string;
    cancelled?: boolean;
    error?: string;
  }> => {
    if (!payload || typeof payload.prompt !== 'string' || !payload.prompt.trim()) {
      return Promise.resolve({ ok: false, status: 400, error: 'INVALID_PROMPT' });
    }
    const safePayload = {
      streamId: typeof payload.streamId === 'string' ? payload.streamId : undefined,
      prompt: payload.prompt,
      model: typeof payload.model === 'string' ? payload.model : undefined,
      messages: Array.isArray(payload.messages)
        ? payload.messages
            .filter(
              (m): m is { role: string; content: string } =>
                Boolean(m) && typeof m.role === 'string' && typeof m.content === 'string'
            )
            .map((m) => ({ role: m.role, content: m.content }))
        : undefined,
      conversationId: typeof payload.conversationId === 'string' ? payload.conversationId : undefined,
      approvalToken: typeof payload.approvalToken === 'string' ? payload.approvalToken : undefined,
    };
    return ipcRenderer.invoke('nova:inference:stream-start', safePayload).catch((err: unknown) => {
      const rawMsg = err instanceof Error ? err.message : '';
      const code = rawMsg.includes('No handler registered')
        ? 'IPC_HANDLER_MISSING'
        : 'IPC_INVOKE_FAILED';
      return { ok: false, status: 500, error: code };
    });
  },

  cancelInferenceStream: (streamId?: string): Promise<{ ok: boolean; error?: string }> => {
    return ipcRenderer
      .invoke('nova:inference:stream-cancel', typeof streamId === 'string' ? streamId : undefined)
      .catch(() => ({ ok: false, error: 'IPC_INVOKE_FAILED' }));
  },

  onInferenceStreamEvent: (callback: (event: Record<string, unknown>) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: Record<string, unknown>) => {
      callback(data);
    };
    ipcRenderer.on('nova:inference:stream-event', handler);
    return () => {
      ipcRenderer.removeListener('nova:inference:stream-event', handler);
    };
  },

  listWindowsApps: (options?: { forceRefresh?: boolean }): Promise<{
    ok: boolean;
    installedApps: Array<{
      id: string;
      name: string;
      executablePath?: string;
      publisher?: string;
      source: string;
      isSystem?: boolean;
    }>;
    partial?: boolean;
    failedHives?: string[];
    completedHives?: string[];
    runningProcesses: Array<{ name: string; pid: number }>;
    error?: string;
  }> => ipcRenderer.invoke('nova:apps:list', options),

  launchWindowsApp: (payload: {
    appName: string;
    approved: boolean;
  }): Promise<{
    ok: boolean;
    processId?: number;
    targetPath?: string;
    message?: string;
    error?: string;
  }> => {
    if (!payload || typeof payload.appName !== 'string' || !payload.appName.trim()) {
      return Promise.resolve({ ok: false, error: 'INVALID_APP_NAME' });
    }
    // Never forward renderer-supplied executable paths to main process
    return ipcRenderer.invoke('nova:apps:launch', {
      appName: payload.appName.trim(),
      approved: payload.approved === true,
    });
  },

  respondInferenceApproval: (
    approvalId: string,
    decision: 'approve' | 'reject'
  ): Promise<{
    ok: boolean;
    decision?: 'approve' | 'reject';
    nativeResult?: {
      status?: string;
      message?: string;
      resultData?: Record<string, unknown>;
      errorReason?: string;
      durationSeconds?: number;
    };
    error?: string;
  }> => {
    if (typeof approvalId !== 'string' || !approvalId.trim()) {
      return Promise.resolve({ ok: false, error: 'INVALID_APPROVAL_ID' });
    }
    return ipcRenderer.invoke('nova:inference:approval', { approvalId, decision });
  },

  listConversations: (options?: { limit?: number; offset?: number }): Promise<{
    ok: boolean;
    status?: number;
    data?: Array<Record<string, unknown>>;
    error?: string;
  }> => ipcRenderer.invoke('nova:conversations:list', options),

  searchConversations: (
    query: string,
    limit?: number
  ): Promise<{
    ok: boolean;
    status?: number;
    data?: Array<Record<string, unknown>>;
    error?: string;
  }> => {
    if (typeof query !== 'string' || !query.trim()) {
      return Promise.resolve({ ok: true, status: 200, data: [] });
    }
    return ipcRenderer.invoke('nova:conversations:search', { query: query.trim(), limit });
  },

  createConversation: (
    title: string
  ): Promise<{
    ok: boolean;
    status?: number;
    data?: Record<string, unknown>;
    error?: string;
  }> => {
    if (typeof title !== 'string' || !title.trim()) {
      return Promise.resolve({ ok: false, status: 400, error: 'INVALID_TITLE' });
    }
    return ipcRenderer.invoke('nova:conversations:create', { title: title.trim() });
  },

  getConversationMessages: (
    conversationId: string
  ): Promise<{
    ok: boolean;
    status?: number;
    data?: Array<Record<string, unknown>>;
    error?: string;
  }> => {
    if (typeof conversationId !== 'string' || !conversationId.trim()) {
      return Promise.resolve({ ok: false, status: 400, error: 'INVALID_CONVERSATION_ID' });
    }
    return ipcRenderer.invoke('nova:conversations:get-messages', conversationId);
  },

  addConversationMessage: (
    conversationId: string,
    role: string,
    content: string
  ): Promise<{
    ok: boolean;
    status?: number;
    data?: Record<string, unknown>;
    error?: string;
  }> => {
    if (
      typeof conversationId !== 'string' ||
      !conversationId.trim() ||
      typeof role !== 'string' ||
      typeof content !== 'string' ||
      !content.trim()
    ) {
      return Promise.resolve({ ok: false, status: 400, error: 'INVALID_MESSAGE' });
    }
    return ipcRenderer.invoke('nova:conversations:add-message', { conversationId, role, content });
  },

  renameConversation: (
    conversationId: string,
    title: string
  ): Promise<{
    ok: boolean;
    status?: number;
    data?: Record<string, unknown>;
    error?: string;
  }> => {
    if (
      typeof conversationId !== 'string' ||
      !conversationId.trim() ||
      typeof title !== 'string' ||
      !title.trim()
    ) {
      return Promise.resolve({ ok: false, status: 400, error: 'INVALID_RENAME_PAYLOAD' });
    }
    return ipcRenderer.invoke('nova:conversations:rename', { conversationId, title: title.trim() });
  },

  deleteConversation: (
    conversationId: string
  ): Promise<{
    ok: boolean;
    status?: number;
    error?: string;
  }> => {
    if (typeof conversationId !== 'string' || !conversationId.trim()) {
      return Promise.resolve({ ok: false, status: 400, error: 'INVALID_CONVERSATION_ID' });
    }
    return ipcRenderer.invoke('nova:conversations:delete', conversationId);
  },

  listKnowledgeDocuments: (options?: {
    workspace?: string;
    limit?: number;
  }): Promise<{
    ok: boolean;
    status?: number;
    data?: Record<string, unknown>;
    error?: string;
    message?: string;
  }> => ipcRenderer.invoke('nova:rag:list-documents', options),

  getKnowledgeDocument: (
    docId: string
  ): Promise<{
    ok: boolean;
    status?: number;
    data?: Record<string, unknown>;
    error?: string;
    message?: string;
  }> => ipcRenderer.invoke('nova:rag:get-document', docId),

  ingestKnowledgeDocument: (payload: {
    filename: string;
    title?: string;
    content_text?: string;
    content_base64?: string;
    workspace?: string;
  }): Promise<{
    ok: boolean;
    status?: number;
    data?: Record<string, unknown>;
    error?: string;
    message?: string;
  }> => ipcRenderer.invoke('nova:rag:ingest-document', payload),

  deleteKnowledgeDocument: (
    docId: string
  ): Promise<{
    ok: boolean;
    status?: number;
    data?: Record<string, unknown>;
    error?: string;
    message?: string;
  }> => ipcRenderer.invoke('nova:rag:delete-document', docId),

  searchKnowledgeDocuments: (payload: {
    query: string;
    workspace?: string;
    limit?: number;
    min_similarity?: number;
  }): Promise<{
    ok: boolean;
    status?: number;
    data?: Record<string, unknown>;
    error?: string;
    message?: string;
  }> => ipcRenderer.invoke('nova:rag:search-documents', payload),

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
