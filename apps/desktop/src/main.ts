import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, globalShortcut, ipcMain } from 'electron';
import { CompanionShortcutManager } from './shortcutManager';
import { BackendAuthManager } from './backendAuthManager';
import { ApprovedTaskLedger, computeCanonicalArgsHash, SwarmApprovalBroker } from './swarmRunner';
import {
  assessRunRecovery,
  isSideEffectingTool,
  PersistedSwarmRunStatus,
  PersistedSwarmTaskSummary,
  ReconciliationOutcome,
  SwarmHistoryStore,
} from './swarmHistoryStore';
import type { SwarmRuntimeModule } from './swarmRuntimeTypes';

let mainWindow: BrowserWindow | null = null;
let companionWindow: BrowserWindow | null = null;
let shortcutManager: CompanionShortcutManager | null = null;
const swarmBroker = new SwarmApprovalBroker();
const backendAuth = new BackendAuthManager();
let historyStore: SwarmHistoryStore | null = null;
let bridgeServer: InstanceType<SwarmRuntimeModule['NativeBridgeServer']> | null = null;
let bridgeApprovalSecret: string | null = null;
let bridgeStarted = false;
let bridgeStartPromise: Promise<boolean> | null = null;
const pendingChatApprovals = new Map<
  string,
  {
    toolName: string;
    action: string;
    appName?: string;
    parameters: Record<string, unknown>;
    userId: string;
    createdAtMs: number;
  }
>();
const ALLOWLISTED_CHAT_SYSTEM_ACTIONS = new Set([
  'GET_SYSTEM_INFO',
  'LIST_PROCESSES',
  'GET_ACTIVE_WINDOW',
  'LIST_INSTALLED_APPS',
]);
const activeAppLaunches = new Set<string>();

async function ensureNativeBridgeStarted(): Promise<boolean> {
  if (bridgeStarted && bridgeServer && (bridgeServer.isRunning ? bridgeServer.isRunning() : true)) {
    return true;
  }
  if (bridgeStartPromise) return bridgeStartPromise;
  bridgeStartPromise = (async () => {
    const port = 3001;
    try {
      const { NativeBridgeServer } = loadSwarmRuntime();
      if (!bridgeServer) {
        bridgeApprovalSecret = crypto.randomBytes(32).toString('hex');
        bridgeServer = new NativeBridgeServer({ approvalSecret: bridgeApprovalSecret });
      }
      const ok = await bridgeServer.start(port);
      bridgeStarted = ok;
      if (!ok) {
        const lastErr = bridgeServer.getLastStartError?.();
        console.error('[Main] Native Bridge failed to start:', lastErr ?? { code: 'START_FAILED', port, message: 'Unknown startup failure.' });
      }
      return ok;
    } catch (err) {
      bridgeStarted = false;
      const errObj = err as NodeJS.ErrnoException;
      console.error('[Main] Native Bridge startup exception:', {
        code: errObj?.code || 'EXCEPTION',
        port,
        message: errObj?.message || String(err),
      });
      return false;
    } finally {
      bridgeStartPromise = null;
    }
  })();
  return bridgeStartPromise;
}
let activeOrchestrator: InstanceType<SwarmRuntimeModule['SwarmOrchestrator']> | null = null;
const MAX_RECENT_TRACE_EVENTS = 200;
let recentTraceEvents: Array<Record<string, unknown>> = [];

function loadSwarmRuntime(): SwarmRuntimeModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require(path.join(__dirname, 'swarmRuntime.cjs')) as SwarmRuntimeModule;
}

function mintApprovalTokenForMain(
  secret: string,
  ctx: {
    userId: string;
    capability: string;
    action: string;
    target: Record<string, unknown>;
    parameters: Record<string, unknown>;
  }
): string {
  const { computeNativeBridgeArgsHash } = loadSwarmRuntime();
  const payload = {
    jti: `nbjti_${crypto.randomBytes(12).toString('hex')}`,
    sub: ctx.userId,
    cap: ctx.capability,
    act: ctx.action,
    argsHash: computeNativeBridgeArgsHash(ctx.capability, ctx.action, ctx.target, ctx.parameters),
    exp: Date.now() + 60_000,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payloadB64).digest('hex');
  return `nbappr_v1.${payloadB64}.${sig}`;
}

function resolveFrontendTarget(): { url?: string; file?: string } {
  const devUrl = process.env.NOVA_FRONTEND_URL || 'http://127.0.0.1:3000';
  const distIndex = path.resolve(__dirname, '../../frontend/dist/index.html');
  if (process.env.NODE_ENV === 'production' && fs.existsSync(distIndex)) {
    return { file: distIndex };
  }
  return { url: devUrl };
}

function handleCompanionShortcutTrigger(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  if (shortcutManager?.getConfig().alwaysOnTop) {
    mainWindow.setAlwaysOnTop(true, 'floating');
  }
  mainWindow.webContents.send('nova:companion-toggle-visibility');
}

function emitCompanionState(state: string, label?: string): void {
  if (companionWindow && !companionWindow.isDestroyed()) {
    companionWindow.webContents.send('nova:companion:state-update', { state, label });
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('nova:companion:state-update', { state, label });
  }
}

function mapSwarmStatusToCompanionState(status: string): string {
  switch (status) {
    case 'PLANNING':
      return 'thinking';
    case 'RUNNING':
      return 'working';
    case 'AWAITING_APPROVAL':
      return 'approval_required';
    case 'COMPLETED':
      return 'celebration';
    case 'FAILED':
      return 'error';
    case 'CANCELLED':
    default:
      return 'idle';
  }
}

function createCompanionPetWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 260,
    height: 260,
    transparent: true,
    frame: false,
    hasShadow: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setAlwaysOnTop(true, 'floating');
  win.setIgnoreMouseEvents(true, { forward: true });

  const target = resolveFrontendTarget();
  if (target.file) {
    void win.loadFile(target.file, { hash: '/companion' });
  } else if (target.url) {
    void win.loadURL(`${target.url}#/companion`);
  }

  win.on('closed', () => {
    companionWindow = null;
  });
  return win;
}

function createMainWindow(): BrowserWindow {
  const alwaysOnTop = shortcutManager?.getConfig().alwaysOnTop ?? false;
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    alwaysOnTop,
    backgroundColor: '#0b0d12',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (alwaysOnTop) {
    win.setAlwaysOnTop(true, 'floating');
  }

  const target = resolveFrontendTarget();
  const initialPath = backendAuth.getStatus().authenticated ? '/' : '/auth';
  if (target.file) {
    void win.loadFile(target.file, { hash: initialPath });
  } else if (target.url) {
    const base = target.url.replace(/\/+$/, '');
    void win.loadURL(`${base}${initialPath}`);
  }

  // Main-process navigation guard: bounce unauthenticated in-page navigation back to /auth
  // Supports both HashRouter (file:// production) and BrowserRouter (http:// dev) without reload loops
  win.webContents.on('did-navigate-in-page', (_event, url) => {
    if (backendAuth.getStatus().authenticated) return;
    let isAuthRoute = false;
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'file:') {
        const hash = parsed.hash || '';
        isAuthRoute =
          hash === '#/auth' || hash.startsWith('#/auth?') || hash.startsWith('#/auth/');
      } else {
        isAuthRoute =
          parsed.pathname === '/auth' || parsed.pathname.startsWith('/auth/');
      }
    } catch {
      isAuthRoute = url.includes('#/auth');
    }
    if (isAuthRoute) return;
    if (target.file) {
      // Avoid full win.loadFile() reload loop on in-page hash navigation
      void win.webContents.executeJavaScript("if (window.location.hash !== '#/auth') window.location.hash = '#/auth';", true);
    } else if (target.url) {
      void win.webContents.executeJavaScript("if (window.location.pathname !== '/auth') window.history.replaceState(null, '', '/auth');", true);
    }
  });

  win.on('closed', () => {
    mainWindow = null;
  });

  return win;
}

let cancelAllInferenceStreams: () => void = () => {};

function registerIpcHandlers(): void {
  ipcMain.handle('nova:shortcut:get-config', () => {
    return shortcutManager?.getConfig() ?? null;
  });

  ipcMain.handle('nova:shortcut:set', (_event, rawShortcut: unknown) => {
    if (typeof rawShortcut !== 'string' || !shortcutManager) {
      return { ok: false, error: 'Invalid shortcut payload' };
    }
    const result = shortcutManager.setShortcut(rawShortcut);
    mainWindow?.webContents.send('nova:shortcut-config-changed', shortcutManager.getConfig());
    return result;
  });

  ipcMain.handle('nova:shortcut:reset', () => {
    if (!shortcutManager) {
      return { ok: false, error: 'Shortcut manager unavailable' };
    }
    const result = shortcutManager.resetToDefault();
    mainWindow?.webContents.send('nova:shortcut-config-changed', shortcutManager.getConfig());
    return result;
  });

  ipcMain.handle('nova:shortcut:set-always-on-top', (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean' || !shortcutManager) {
      return { ok: false, error: 'Invalid alwaysOnTop payload' };
    }
    const cfg = shortcutManager.setAlwaysOnTop(enabled);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setAlwaysOnTop(cfg.alwaysOnTop, 'floating');
    }
    mainWindow?.webContents.send('nova:shortcut-config-changed', cfg);
    return { ok: true, ...cfg };
  });

  const isAuthorizedSender = (event: Electron.IpcMainInvokeEvent): boolean => {
    const mainOk = Boolean(
      mainWindow && !mainWindow.isDestroyed() && event.senderFrame === mainWindow.webContents.mainFrame
    );
    const petOk = Boolean(
      companionWindow && !companionWindow.isDestroyed() && event.senderFrame === companionWindow.webContents.mainFrame
    );
    return mainOk || petOk;
  };

  ipcMain.handle('nova:companion:toggle-pet', (event) => {
    if (!isAuthorizedSender(event)) return { ok: false, visible: false };
    if (!companionWindow || companionWindow.isDestroyed()) {
      companionWindow = createCompanionPetWindow();
      return { ok: true, visible: true };
    }
    if (companionWindow.isVisible()) {
      companionWindow.hide();
      return { ok: true, visible: false };
    }
    companionWindow.show();
    companionWindow.setAlwaysOnTop(true, 'floating');
    return { ok: true, visible: true };
  });

  ipcMain.on('nova:companion:set-ignore-mouse', (event, ignore: unknown) => {
    if (!companionWindow || companionWindow.isDestroyed()) return;
    if (event.senderFrame !== companionWindow.webContents.mainFrame) return;
    if (typeof ignore !== 'boolean') return;
    companionWindow.setIgnoreMouseEvents(ignore, { forward: true });
  });

  const ALLOWED_COMPANION_STATES = new Set([
    'idle',
    'wake',
    'listening',
    'thinking',
    'speaking',
    'research',
    'working',
    'walking',
    'head_tilt',
    'approval_required',
    'celebration',
    'error',
    'sleeping',
  ]);
  let lastCompanionBroadcastKey = '';

  ipcMain.on('nova:companion:push-state', (event, payload: unknown) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (event.senderFrame !== mainWindow.webContents.mainFrame) return;
    if (!payload || typeof payload !== 'object') return;
    const rec = payload as Record<string, unknown>;
    const state = typeof rec.state === 'string' ? rec.state : '';
    if (!ALLOWED_COMPANION_STATES.has(state)) return;
    const label = typeof rec.label === 'string' ? rec.label.slice(0, 160) : '';
    const key = `${state}|${label}`;
    if (lastCompanionBroadcastKey === key) return;
    lastCompanionBroadcastKey = key;
    if (companionWindow && !companionWindow.isDestroyed()) {
      companionWindow.webContents.send('nova:companion:state-update', { state, label });
    }
  });

  ipcMain.handle('nova:auth:status', (event) => {
    if (!isAuthorizedSender(event)) return { authenticated: false };
    try {
      return backendAuth.getStatus();
    } catch {
      return { authenticated: false };
    }
  });

  ipcMain.handle('nova:auth:register', async (event, payload: unknown) => {
    if (!isAuthorizedSender(event)) {
      return { ok: false, status: { authenticated: false }, error: 'UNAUTHORIZED_SENDER' };
    }
    if (!payload || typeof payload !== 'object') {
      return { ok: false, status: backendAuth.getStatus(), error: 'INVALID_REGISTRATION_INPUT' };
    }
    const p = payload as Record<string, unknown>;
    if (
      typeof p.email !== 'string' ||
      typeof p.username !== 'string' ||
      typeof p.password !== 'string'
    ) {
      return { ok: false, status: backendAuth.getStatus(), error: 'INVALID_REGISTRATION_INPUT' };
    }
    return backendAuth.register({
      email: p.email,
      username: p.username,
      password: p.password,
      displayName: typeof p.displayName === 'string' ? p.displayName : undefined,
    });
  });

  ipcMain.handle('nova:auth:login', async (event, payload: unknown) => {
    if (!isAuthorizedSender(event)) {
      return { ok: false, status: { authenticated: false }, error: 'UNAUTHORIZED_SENDER' };
    }
    if (!payload || typeof payload !== 'object') {
      return { ok: false, status: backendAuth.getStatus(), error: 'INVALID_LOGIN_PAYLOAD' };
    }
    const p = payload as Record<string, unknown>;
    if (typeof p.usernameOrEmail !== 'string' || typeof p.password !== 'string') {
      return { ok: false, status: backendAuth.getStatus(), error: 'INVALID_CREDENTIALS_INPUT' };
    }
    return backendAuth.login(p.usernameOrEmail, p.password);
  });

  ipcMain.handle('nova:auth:logout', async (event) => {
    if (!isAuthorizedSender(event)) {
      return { ok: false, status: { authenticated: false }, error: 'UNAUTHORIZED_SENDER' };
    }
    return backendAuth.logout();
  });

  const activeInferenceStreams = new Map<string, AbortController>();
  cancelAllInferenceStreams = () => {
    for (const [id, ctrl] of activeInferenceStreams.entries()) {
      ctrl.abort();
      activeInferenceStreams.delete(id);
    }
  };
  const capturePendingChatApprovals = (
    toolCalls: unknown[],
    userId: string
  ) => {
    for (const tc of toolCalls) {
      if (tc && typeof tc === 'object') {
        const rec = tc as Record<string, unknown>;
        if (rec.requires_approval === true && typeof rec.approval_id === 'string') {
          const args =
            rec.arguments && typeof rec.arguments === 'object'
              ? (rec.arguments as Record<string, unknown>)
              : {};
          const action = typeof args.action === 'string' ? args.action.toUpperCase().trim() : '';
          const appName =
            typeof args.app_name === 'string' && args.app_name.trim()
              ? args.app_name.trim()
              : typeof args.appName === 'string' && args.appName.trim()
                ? args.appName.trim()
                : undefined;
          const params =
            args.parameters && typeof args.parameters === 'object'
              ? (args.parameters as Record<string, unknown>)
              : {};
          pendingChatApprovals.set(rec.approval_id, {
            toolName: typeof rec.tool_name === 'string' ? rec.tool_name : '',
            action,
            appName,
            parameters: params,
            userId: userId || 'authenticated-user',
            createdAtMs: Date.now(),
          });
        }
      }
    }
  };

  ipcMain.handle('nova:inference:chat', async (event, rawPayload: unknown) => {
    const authStatus = backendAuth.getStatus();
    const hasAccessToken = Boolean(backendAuth.getAccessToken());
    if (!isAuthorizedSender(event)) {
      console.warn('[nova:inference:chat] denied: UNAUTHORIZED_SENDER');
      return { ok: false, status: 403, error: 'UNAUTHORIZED_SENDER' };
    }
    if (!authStatus.authenticated || !hasAccessToken) {
      console.warn('[nova:inference:chat] denied: AUTH_REQUIRED', {
        authenticated: authStatus.authenticated,
        hasAccessToken,
      });
      return { ok: false, status: 401, error: 'AUTH_REQUIRED' };
    }
    if (!rawPayload || typeof rawPayload !== 'object') {
      console.warn('[nova:inference:chat] rejected: INVALID_PROMPT (payload type)');
      return { ok: false, status: 400, error: 'INVALID_PROMPT' };
    }
    const p = rawPayload as Record<string, unknown>;
    const prompt = typeof p.prompt === 'string' ? p.prompt.trim() : '';
    if (!prompt) {
      console.warn('[nova:inference:chat] rejected: INVALID_PROMPT (empty)');
      return { ok: false, status: 400, error: 'INVALID_PROMPT' };
    }
    const safeMessages = Array.isArray(p.messages)
      ? p.messages
          .filter(
            (m): m is { role: string; content: string } =>
              Boolean(m) &&
              typeof m === 'object' &&
              typeof (m as Record<string, unknown>).role === 'string' &&
              typeof (m as Record<string, unknown>).content === 'string'
          )
          .map((m) => ({ role: m.role, content: m.content }))
      : undefined;
    try {
      const t0 = Date.now();
      const res = await backendAuth.fetchWithAuth(
        '/api/v1/inference/chat',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt,
            model: typeof p.model === 'string' ? p.model : 'qwen3:8b',
            messages: safeMessages && safeMessages.length > 0 ? safeMessages : undefined,
            conversation_id: typeof p.conversationId === 'string' ? p.conversationId : undefined,
            tools_enabled: true,
            use_deterministic_tools: true,
            approval_token: typeof p.approvalToken === 'string' ? p.approvalToken : undefined,
          }),
        },
        { timeoutMs: 90_000 }
      );
      const elapsedMs = Date.now() - t0;
      if (!res.ok) {
        let detail = `BACKEND_HTTP_${res.status}`;
        if (res.status === 401 || res.status === 403) {
          detail = res.status === 401 ? 'AUTH_REQUIRED' : 'PERMISSION_DENIED';
        }
        console.warn('[nova:inference:chat] backend rejected', {
          status: res.status,
          error: detail,
          elapsedMs,
        });
        return { ok: false, status: res.status, error: detail };
      }
      const data = (await res.json()) as Record<string, unknown>;
      // Capture pending approval metadata inside main-process memory so renderer cannot tamper with args
      const toolCalls = Array.isArray(data.tool_calls) ? data.tool_calls : [];
      capturePendingChatApprovals(toolCalls, authStatus.usernameOrEmail || 'authenticated-user');
      console.info('[nova:inference:chat] backend ok', {
        status: res.status,
        elapsedMs,
        hasContent: typeof data.content === 'string' && data.content.length > 0,
        toolCalls: toolCalls.length,
      });
      return { ok: true, status: 200, data };
    } catch (err) {
      const errName = err instanceof Error ? err.name : 'UnknownError';
      const errMsg = err instanceof Error ? err.message : '';
      let errorCode = 'BACKEND_UNAVAILABLE';
      let statusCode = 503;
      if (errMsg === 'NOT_AUTHENTICATED') {
        errorCode = 'AUTH_REQUIRED';
        statusCode = 401;
      } else if (errName === 'AbortError') {
        errorCode = 'BACKEND_TIMEOUT';
        statusCode = 504;
      }
      console.warn('[nova:inference:chat] request error', {
        errName,
        errorCode,
        statusCode,
      });
      return { ok: false, status: statusCode, error: errorCode };
    }
  });

  ipcMain.handle('nova:inference:stream-start', async (event, rawPayload: unknown) => {
    const authStatus = backendAuth.getStatus();
    const hasAccessToken = Boolean(backendAuth.getAccessToken());
    if (!isAuthorizedSender(event)) {
      return { ok: false, status: 403, error: 'UNAUTHORIZED_SENDER' };
    }
    if (!authStatus.authenticated || !hasAccessToken) {
      return { ok: false, status: 401, error: 'AUTH_REQUIRED' };
    }
    if (!rawPayload || typeof rawPayload !== 'object') {
      return { ok: false, status: 400, error: 'INVALID_PROMPT' };
    }
    const p = rawPayload as Record<string, unknown>;
    const prompt = typeof p.prompt === 'string' ? p.prompt.trim() : '';
    if (!prompt) {
      return { ok: false, status: 400, error: 'INVALID_PROMPT' };
    }
    const conversationId = typeof p.conversationId === 'string' ? p.conversationId : undefined;
    const streamId =
      typeof p.streamId === 'string' && p.streamId.trim().length > 0 && p.streamId.length <= 128
        ? p.streamId.trim()
        : `stream_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

    // Cancel any existing stream sharing the same ID
    const existingCtrl = activeInferenceStreams.get(streamId);
    if (existingCtrl) {
      existingCtrl.abort();
      activeInferenceStreams.delete(streamId);
    }

    const safeMessages = Array.isArray(p.messages)
      ? p.messages
          .filter(
            (m): m is { role: string; content: string } =>
              Boolean(m) &&
              typeof m === 'object' &&
              typeof (m as Record<string, unknown>).role === 'string' &&
              typeof (m as Record<string, unknown>).content === 'string'
          )
          .map((m) => ({ role: m.role, content: m.content }))
      : undefined;

    const controller = new AbortController();
    activeInferenceStreams.set(streamId, controller);

    const emitStreamEvent = (payload: Record<string, unknown>) => {
      if (mainWindow && !mainWindow.isDestroyed() && !event.sender.isDestroyed()) {
        event.sender.send('nova:inference:stream-event', {
          streamId,
          conversationId,
          ...payload,
        });
      }
    };

    try {
      const res = await backendAuth.fetchWithAuth(
        '/api/v1/inference/stream',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            'X-Nova-Stream-Format': 'json',
          },
          body: JSON.stringify({
            prompt,
            model: typeof p.model === 'string' ? p.model : 'qwen3:8b',
            messages: safeMessages && safeMessages.length > 0 ? safeMessages : undefined,
            conversation_id: conversationId,
            tools_enabled: true,
            use_deterministic_tools: true,
            stream: true,
            approval_token: typeof p.approvalToken === 'string' ? p.approvalToken : undefined,
          }),
        },
        { timeoutMs: 120_000, signal: controller.signal }
      );

      if (!res.ok) {
        let detail = `BACKEND_HTTP_${res.status}`;
        if (res.status === 401) detail = 'AUTH_REQUIRED';
        else if (res.status === 403) detail = 'PERMISSION_DENIED';
        emitStreamEvent({ type: 'error', error: detail, message: detail });
        return { ok: false, status: res.status, error: detail, streamId };
      }
      if (!res.body) {
        emitStreamEvent({ type: 'error', error: 'STREAM_BODY_EMPTY', message: 'Empty stream response.' });
        return { ok: false, status: 502, error: 'STREAM_BODY_EMPTY', streamId };
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = '';
      let sawTerminal = false;
      let terminalApproval: Record<string, unknown> | undefined;
      let accumulatedText = '';
      let terminalStatus: string | undefined;
      let terminalError: string | undefined;

      const handleBlock = (block: string) => {
        if (!block.trim()) return;
        let evName = currentEvent || 'token';
        const dataLines: string[] = [];
        for (const rawLine of block.split(/\r?\n/)) {
          if (rawLine.startsWith('event:')) {
            evName = rawLine.slice(6).trim();
          } else if (rawLine.startsWith('data:')) {
            dataLines.push(rawLine.startsWith('data: ') ? rawLine.slice(6) : rawLine.slice(5));
          }
        }
        currentEvent = '';
        const rawData = dataLines.join('\n').trim();
        if (!rawData) return;

        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(rawData) as Record<string, unknown>;
        } catch {
          // Plain-text fallback compatibility
          emitStreamEvent({ type: 'token', text: rawData });
          return;
        }
        const type = typeof parsed.type === 'string' ? parsed.type : evName;
        if (type === 'token' && typeof parsed.text === 'string' && parsed.text) {
          accumulatedText += parsed.text;
        }
        if (type === 'approval') {
          const calls = Array.isArray(parsed.tool_calls)
            ? parsed.tool_calls
            : parsed.approval
              ? [parsed.approval]
              : [];
          capturePendingChatApprovals(calls, authStatus.usernameOrEmail || 'authenticated-user');
          if (parsed.approval && typeof parsed.approval === 'object') {
            terminalApproval = parsed.approval as Record<string, unknown>;
          } else if (calls.length > 0 && calls[0] && typeof calls[0] === 'object') {
            terminalApproval = calls[0] as Record<string, unknown>;
          }
        }
        if (type === 'done') {
          sawTerminal = true;
          terminalStatus =
            typeof parsed.execution_status === 'string' ? parsed.execution_status : 'COMPLETE';
        } else if (type === 'cancelled') {
          sawTerminal = true;
          terminalStatus = 'CANCELLED';
        } else if (type === 'error') {
          sawTerminal = true;
          terminalStatus = 'ERROR';
          terminalError = typeof parsed.error === 'string' ? parsed.error : 'STREAM_ERROR';
        }
        emitStreamEvent({ ...parsed, type });
      };

      while (true) {
        if (controller.signal.aborted) {
          await reader.cancel().catch(() => {});
          if (!sawTerminal) {
            emitStreamEvent({ type: 'cancelled', is_final: true });
            sawTerminal = true;
          }
          break;
        }
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let sepIdx = buffer.indexOf('\n\n');
        while (sepIdx !== -1) {
          const block = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          handleBlock(block);
          sepIdx = buffer.indexOf('\n\n');
        }
      }
      if (buffer.trim()) {
        handleBlock(buffer);
      }
      if (controller.signal.aborted && !sawTerminal) {
        emitStreamEvent({ type: 'cancelled', is_final: true });
      }
      return {
        ok: true,
        status: 200,
        streamId,
        cancelled: controller.signal.aborted || terminalStatus === 'CANCELLED',
        terminalApproval,
        terminalContent: accumulatedText || undefined,
        terminalStatus,
        terminalError,
      };
    } catch (err) {
      const errName = err instanceof Error ? err.name : 'UnknownError';
      if (controller.signal.aborted) {
        emitStreamEvent({ type: 'cancelled', is_final: true });
        return { ok: true, status: 200, streamId, cancelled: true };
      }
      const errMsg = err instanceof Error ? err.message : '';
      const errorCode =
        errMsg === 'NOT_AUTHENTICATED'
          ? 'AUTH_REQUIRED'
          : errName === 'AbortError'
            ? 'BACKEND_TIMEOUT'
            : 'BACKEND_UNAVAILABLE';
      const statusCode =
        errorCode === 'AUTH_REQUIRED' ? 401 : errorCode === 'BACKEND_TIMEOUT' ? 504 : 503;
      emitStreamEvent({ type: 'error', error: errorCode, message: errorCode, is_final: true });
      return { ok: false, status: statusCode, error: errorCode, streamId };
    } finally {
      if (activeInferenceStreams.get(streamId) === controller) {
        activeInferenceStreams.delete(streamId);
      }
    }
  });

  ipcMain.handle('nova:inference:stream-cancel', (event, rawStreamId: unknown) => {
    if (!isAuthorizedSender(event)) {
      return { ok: false, error: 'UNAUTHORIZED_SENDER' };
    }
    if (typeof rawStreamId === 'string' && rawStreamId.trim()) {
      const ctrl = activeInferenceStreams.get(rawStreamId.trim());
      if (ctrl) {
        ctrl.abort();
        activeInferenceStreams.delete(rawStreamId.trim());
      }
      return { ok: true };
    }
    for (const [id, ctrl] of activeInferenceStreams.entries()) {
      ctrl.abort();
      activeInferenceStreams.delete(id);
    }
    return { ok: true };
  });

  ipcMain.handle('nova:apps:list', async (event, rawOptions: unknown) => {
    if (!isAuthorizedSender(event)) {
      return { ok: false, error: 'UNAUTHORIZED_SENDER', installedApps: [], runningProcesses: [] };
    }
    const forceRefresh =
      Boolean(rawOptions && typeof rawOptions === 'object' && (rawOptions as Record<string, unknown>).forceRefresh === true);
    try {
      const started = await ensureNativeBridgeStarted();
      if (!started || !bridgeServer || !bridgeApprovalSecret) {
        return { ok: false, error: 'NATIVE_BRIDGE_UNAVAILABLE', installedApps: [], runningProcesses: [] };
      }
      const sessionToken = bridgeServer.getSessionSecret();
      const userId = backendAuth.getStatus().usernameOrEmail || 'electron-desktop-owner';
      const { NativeBridgeClient } = loadSwarmRuntime();
      const client = new NativeBridgeClient('http://127.0.0.1:3001');

      const [appsRes, procsRes] = await Promise.all([
        client.executeNative({
          requestId: `apps-list-${crypto.randomBytes(6).toString('hex')}`,
          userId,
          capability: 'SYSTEM_CONTROL',
          action: 'LIST_INSTALLED_APPS',
          target: {},
          parameters: { forceRefresh },
          authorization: {
            userId,
            sessionToken,
            approvalToken: mintApprovalTokenForMain(bridgeApprovalSecret, {
              userId,
              capability: 'SYSTEM_CONTROL',
              action: 'LIST_INSTALLED_APPS',
              target: {},
              parameters: { forceRefresh },
            }),
            approvedBy: 'electron-main-read-only',
          },
        }),
        client.executeNative({
          requestId: `apps-procs-${crypto.randomBytes(6).toString('hex')}`,
          userId,
          capability: 'SYSTEM_CONTROL',
          action: 'LIST_PROCESSES',
          target: {},
          parameters: {},
          authorization: {
            userId,
            sessionToken,
            approvalToken: mintApprovalTokenForMain(bridgeApprovalSecret, {
              userId,
              capability: 'SYSTEM_CONTROL',
              action: 'LIST_PROCESSES',
              target: {},
              parameters: {},
            }),
            approvedBy: 'electron-main-read-only',
          },
        }),
      ]);

      return {
        ok: appsRes.status === 'COMPLETED',
        installedApps: Array.isArray(appsRes.resultData?.installedApps)
          ? appsRes.resultData?.installedApps
          : [],
        partial: Boolean(appsRes.resultData?.installedAppsPartial),
        failedHives: Array.isArray(appsRes.resultData?.installedAppsFailedHives)
          ? appsRes.resultData?.installedAppsFailedHives
          : [],
        completedHives: Array.isArray(appsRes.resultData?.installedAppsCompletedHives)
          ? appsRes.resultData?.installedAppsCompletedHives
          : [],
        runningProcesses: Array.isArray(procsRes.resultData?.processDetails)
          ? procsRes.resultData?.processDetails
          : [],
        error: appsRes.status === 'COMPLETED' ? undefined : appsRes.errorReason || 'APP_DISCOVERY_FAILED',
      };
    } catch {
      return { ok: false, error: 'APP_DISCOVERY_FAILED', installedApps: [], runningProcesses: [] };
    }
  });

  ipcMain.handle('nova:apps:launch', async (event, rawPayload: unknown) => {
    if (!isAuthorizedSender(event)) {
      return { ok: false, error: 'UNAUTHORIZED_SENDER' };
    }
    if (!rawPayload || typeof rawPayload !== 'object') {
      return { ok: false, error: 'INVALID_LAUNCH_PAYLOAD' };
    }
    const p = rawPayload as Record<string, unknown>;
    const appName = typeof p.appName === 'string' ? p.appName.trim() : '';
    const approved = p.approved === true;
    if (!appName || appName.length > 120) {
      return { ok: false, error: 'INVALID_APP_NAME' };
    }
    if (!approved) {
      return { ok: false, error: 'APPROVAL_REQUIRED' };
    }
    const launchKey = appName.toLowerCase();
    if (activeAppLaunches.has(launchKey)) {
      return { ok: false, error: 'LAUNCH_ALREADY_IN_PROGRESS' };
    }
    activeAppLaunches.add(launchKey);
    try {
      const started = await ensureNativeBridgeStarted();
      if (!started || !bridgeServer || !bridgeApprovalSecret) {
        return { ok: false, error: 'NATIVE_BRIDGE_UNAVAILABLE' };
      }
      const sessionToken = bridgeServer.getSessionSecret();
      const userId = backendAuth.getStatus().usernameOrEmail || 'electron-desktop-owner';
      const target = { rawTarget: appName };
      const parameters: Record<string, unknown> = {};
      const { NativeBridgeClient } = loadSwarmRuntime();
      const client = new NativeBridgeClient('http://127.0.0.1:3001');
      const res = await client.executeNative({
        requestId: `app-launch-${crypto.randomBytes(6).toString('hex')}`,
        userId,
        capability: 'APPLICATION_CONTROL',
        action: 'OPEN_APPLICATION',
        target,
        parameters,
        authorization: {
          userId,
          sessionToken,
          approvalToken: mintApprovalTokenForMain(bridgeApprovalSecret, {
            userId,
            capability: 'APPLICATION_CONTROL',
            action: 'OPEN_APPLICATION',
            target,
            parameters,
          }),
          approvedBy: 'electron-main-user-approval',
        },
      });
      return {
        ok: res.status === 'COMPLETED',
        processId: res.resultData?.processId,
        targetPath: res.resultData?.targetPath,
        message: res.message,
        error: res.status === 'COMPLETED' ? undefined : res.errorReason || res.message || 'LAUNCH_FAILED',
      };
    } catch {
      return { ok: false, error: 'LAUNCH_FAILED' };
    } finally {
      activeAppLaunches.delete(launchKey);
    }
  });

  ipcMain.handle('nova:inference:approval', async (event, rawPayload: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, error: 'UNAUTHORIZED_SENDER' };
    if (!backendAuth.getStatus().authenticated) return { ok: false, error: 'AUTH_REQUIRED' };
    if (!rawPayload || typeof rawPayload !== 'object') return { ok: false, error: 'INVALID_APPROVAL_ID' };
    const p = rawPayload as Record<string, unknown>;
    const approvalId = typeof p.approvalId === 'string' ? p.approvalId.trim() : '';
    const decision = p.decision === 'approve' || p.decision === 'reject' ? p.decision : null;
    if (!approvalId || !decision) return { ok: false, error: 'INVALID_APPROVAL_PAYLOAD' };

    const pending = pendingChatApprovals.get(approvalId);
    // Single-use consumption of stored main-process approval metadata
    pendingChatApprovals.delete(approvalId);

    try {
      const res = await backendAuth.fetchWithAuth(
        `/api/v1/inference/approvals/${encodeURIComponent(approvalId)}/${decision}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' } }
      );
      if (!res.ok) {
        console.warn('[nova:inference:approval] backend rejected', { decision, status: res.status });
        return { ok: false, error: `APPROVAL_HTTP_${res.status}` };
      }

      if (decision === 'reject') {
        console.info('[nova:inference:approval] rejected cleanly (no native execution)');
        return { ok: true, decision: 'reject' };
      }

      // Execute approved backend mutations (filesystem + browser) strictly on FastAPI
      // Never executes filesystem/browser tools in Electron and never forwards renderer-supplied arguments.
      const BACKEND_RESUMABLE_TOOLS = new Set([
        'create_file',
        'file_operation',
        'browser_navigate',
        'browser_tabs',
        'browser_click',
        'browser_scroll',
        'browser_type',
        'browser_press_key',
        'browser_fill_form',
        'browser_submit_form',
        'browser_download',
      ]);
      if (
        pending &&
        BACKEND_RESUMABLE_TOOLS.has(pending.toolName) &&
        Date.now() - pending.createdAtMs <= 300_000
      ) {
        const execRes = await backendAuth.fetchWithAuth(
          `/api/v1/inference/approvals/${encodeURIComponent(approvalId)}/execute`,
          { method: 'POST', headers: { 'Content-Type': 'application/json' } },
          { timeoutMs: 120_000 }
        );
        const execData = (await execRes.json().catch(() => null)) as Record<string, unknown> | null;
        if (!execRes.ok || execData?.status !== 'COMPLETED') {
          const errCode =
            typeof execData?.error === 'string'
              ? execData.error
              : `BACKEND_EXEC_HTTP_${execRes.status}`;
          console.warn('[nova:inference:approval] backend file execution failed', {
            toolName: pending.toolName,
            status: execRes.status,
            error: errCode,
          });
          return {
            ok: false,
            decision: 'approve',
            error: errCode,
            nativeResult: {
              status: 'FAILED',
              message: errCode,
            },
          };
        }
        const out =
          execData.output && typeof execData.output === 'object'
            ? (execData.output as Record<string, unknown>)
            : {};
        if (
          out.workflow_state === 'AWAITING_APPROVAL' &&
          typeof out.pending_approval_id === 'string' &&
          out.pending_approval_id &&
          typeof out.pending_tool_name === 'string' &&
          BACKEND_RESUMABLE_TOOLS.has(out.pending_tool_name)
        ) {
          pendingChatApprovals.set(out.pending_approval_id, {
            toolName: out.pending_tool_name,
            action: 'action',
            parameters: {},
            userId: pending.userId,
            createdAtMs: Date.now(),
          });
        }
        console.info('[nova:inference:approval] backend file execution completed', {
          toolName: pending.toolName,
          verified: Boolean(execData.verified),
        });
        const wfSummary = typeof out.summary === 'string' && out.summary.trim() ? out.summary.trim() : '';
        return {
          ok: true,
          decision: 'approve',
          nativeResult: {
            status: 'COMPLETED',
            message: wfSummary
              ? wfSummary
              : typeof execData.verification_details === 'string' && execData.verification_details
                ? `Verified ${pending.toolName}: ${execData.verification_details}`
                : `Verified ${pending.toolName} completed.`,
            resultData: out,
            durationSeconds:
              typeof execData.duration_seconds === 'number' ? execData.duration_seconds : undefined,
          },
        };
      }

      // Execute approved allowlisted open_application action once via Electron's private NativeBridgeServer
      if (
        pending &&
        pending.toolName === 'open_application' &&
        pending.appName &&
        Date.now() - pending.createdAtMs <= 300_000
      ) {
        const launchKey = pending.appName.toLowerCase();
        if (activeAppLaunches.has(launchKey)) {
          return { ok: false, decision: 'approve', error: 'LAUNCH_ALREADY_IN_PROGRESS' };
        }
        activeAppLaunches.add(launchKey);
        try {
          const started = await ensureNativeBridgeStarted();
          if (!started || !bridgeServer || !bridgeApprovalSecret) {
            return { ok: false, decision: 'approve', error: 'NATIVE_BRIDGE_UNAVAILABLE' };
          }
          const sessionToken = bridgeServer.getSessionSecret();
          if (!sessionToken) {
            return { ok: false, decision: 'approve', error: 'MISSING_BRIDGE_SESSION' };
          }
          const target = { rawTarget: pending.appName };
          const parameters: Record<string, unknown> = {};
          const approvalToken = mintApprovalTokenForMain(bridgeApprovalSecret, {
            userId: pending.userId,
            capability: 'APPLICATION_CONTROL',
            action: 'OPEN_APPLICATION',
            target,
            parameters,
          });
          const requestId = `chat-open-${crypto.randomBytes(6).toString('hex')}`;
          const tNative = Date.now();
          const { NativeBridgeClient } = loadSwarmRuntime();
          const client = new NativeBridgeClient('http://127.0.0.1:3001');
          const nativeRes = await client.executeNative({
            requestId,
            userId: pending.userId,
            capability: 'APPLICATION_CONTROL',
            action: 'OPEN_APPLICATION',
            target,
            parameters,
            authorization: {
              userId: pending.userId,
              sessionToken,
              approvalToken,
              approvedBy: 'electron-main-user-approval',
            },
          });
          console.info('[nova:inference:approval] open_application completed', {
            requestId,
            appName: pending.appName,
            status: nativeRes.status,
            errorReason: nativeRes.errorReason,
            processId: nativeRes.resultData?.processId,
            elapsedMs: Date.now() - tNative,
          });
          return {
            ok: nativeRes.status === 'COMPLETED',
            decision: 'approve',
            nativeResult: {
              status: nativeRes.status,
              message: nativeRes.message,
              resultData: nativeRes.resultData,
              errorReason: nativeRes.errorReason,
              durationSeconds: nativeRes.durationSeconds,
            },
            error:
              nativeRes.status === 'COMPLETED'
                ? undefined
                : nativeRes.errorReason || nativeRes.message || 'LAUNCH_FAILED',
          };
        } finally {
          activeAppLaunches.delete(launchKey);
        }
      }

      // Execute approved allowlisted system_control action once via Electron's private NativeBridgeServer
      if (
        pending &&
        pending.toolName === 'system_control' &&
        ALLOWLISTED_CHAT_SYSTEM_ACTIONS.has(pending.action) &&
        Date.now() - pending.createdAtMs <= 300_000
      ) {
        const started = await ensureNativeBridgeStarted();
        if (!started || !bridgeServer || !bridgeApprovalSecret) {
          return { ok: false, error: 'NATIVE_BRIDGE_UNAVAILABLE' };
        }
        const sessionToken = bridgeServer.getSessionSecret();
        if (!sessionToken) {
          return { ok: false, error: 'MISSING_BRIDGE_SESSION' };
        }
        const approvalToken = mintApprovalTokenForMain(bridgeApprovalSecret, {
          userId: pending.userId,
          capability: 'SYSTEM_CONTROL',
          action: pending.action,
          target: {},
          parameters: pending.parameters,
        });
        const requestId = `chat-appr-${crypto.randomBytes(6).toString('hex')}`;
        const tNative = Date.now();
        const { NativeBridgeClient } = loadSwarmRuntime();
        const client = new NativeBridgeClient('http://127.0.0.1:3001');
        const nativeRes = await client.executeNative({
          requestId,
          userId: pending.userId,
          capability: 'SYSTEM_CONTROL',
          action: pending.action,
          target: {},
          parameters: pending.parameters,
          authorization: {
            userId: pending.userId,
            sessionToken,
            approvalToken,
            approvedBy: 'electron-main-user-approval',
          },
        });
        console.info('[nova:inference:approval] native execution completed', {
          requestId,
          action: pending.action,
          status: nativeRes.status,
          errorReason: nativeRes.errorReason,
          elapsedMs: Date.now() - tNative,
        });
        return {
          ok: nativeRes.status === 'COMPLETED',
          decision: 'approve',
          nativeResult: {
            status: nativeRes.status,
            message: nativeRes.message,
            resultData: nativeRes.resultData,
            errorReason: nativeRes.errorReason,
            durationSeconds: nativeRes.durationSeconds,
          },
          error: nativeRes.status === 'COMPLETED' ? undefined : nativeRes.errorReason || 'NATIVE_EXECUTION_FAILED',
        };
      }

      return { ok: true, decision: 'approve' };
    } catch (err) {
      console.warn('[nova:inference:approval] error', {
        errName: err instanceof Error ? err.name : 'UnknownError',
      });
      return { ok: false, error: 'BACKEND_UNAVAILABLE' };
    }
  });

  ipcMain.handle('nova:swarm:get-state', (event) => {
    if (!isAuthorizedSender(event)) return { ok: false, error: 'UNAUTHORIZED_SENDER' };
    return { ok: true, ...swarmBroker.getState(), trace: recentTraceEvents };
  });

  const getRosterForRecovery = () => {
    try {
      const { SwarmAgentSelector } = loadSwarmRuntime();
      if (SwarmAgentSelector) {
        return new SwarmAgentSelector().getAvailableRoster().map((a) => ({
          agentId: a.agentId,
          tools: a.tools,
          isAvailable: a.isAvailable,
        }));
      }
    } catch {
      // fall through
    }
    return [];
  };

  ipcMain.handle('nova:swarm:list-history', (event, rawOptions: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, error: 'UNAUTHORIZED_SENDER', runs: [] };
    if (!historyStore?.isAvailable()) {
      return { ok: false, error: historyStore?.getInitError() || 'HISTORY_UNAVAILABLE', runs: [] };
    }
    const opts =
      rawOptions && typeof rawOptions === 'object' ? (rawOptions as Record<string, unknown>) : {};
    const limit = typeof opts.limit === 'number' ? opts.limit : 50;
    const status = typeof opts.status === 'string' ? opts.status : 'ALL';
    return { ok: true, runs: historyStore.listRuns({ limit, status }) };
  });

  ipcMain.handle('nova:swarm:get-history-run', (event, rawRunId: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, error: 'UNAUTHORIZED_SENDER' };
    if (typeof rawRunId !== 'string' || !rawRunId.trim()) {
      return { ok: false, error: 'INVALID_RUN_ID' };
    }
    if (!historyStore?.isAvailable()) {
      return { ok: false, error: historyStore?.getInitError() || 'HISTORY_UNAVAILABLE' };
    }
    const run = historyStore.getRun(rawRunId.trim());
    if (!run) return { ok: false, error: 'RUN_NOT_FOUND' };
    const recovery =
      historyStore.assessRunRecoveryWithClaims(run.runId, getRosterForRecovery()) ??
      assessRunRecovery(run, getRosterForRecovery());
    return { ok: true, run, recovery };
  });

  ipcMain.handle('nova:swarm:assess-recovery', (event, rawRunId: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, error: 'UNAUTHORIZED_SENDER' };
    if (typeof rawRunId !== 'string' || !rawRunId.trim()) {
      return { ok: false, error: 'INVALID_RUN_ID' };
    }
    if (!historyStore?.isAvailable()) {
      return { ok: false, error: historyStore?.getInitError() || 'HISTORY_UNAVAILABLE' };
    }
    const run = historyStore.getRun(rawRunId.trim());
    if (!run) return { ok: false, error: 'RUN_NOT_FOUND' };
    const recovery =
      historyStore.assessRunRecoveryWithClaims(run.runId, getRosterForRecovery()) ??
      assessRunRecovery(run, getRosterForRecovery());
    return { ok: true, recovery };
  });

  ipcMain.handle('nova:swarm:list-recovery-claims', (event, rawOptions: unknown) => {
    if (!isAuthorizedSender(event)) {
      return { ok: false, error: 'UNAUTHORIZED_SENDER', claims: [] };
    }
    if (!historyStore?.isAvailable()) {
      return { ok: false, error: historyStore?.getInitError() || 'HISTORY_UNAVAILABLE', claims: [] };
    }
    const opts =
      rawOptions && typeof rawOptions === 'object' ? (rawOptions as Record<string, unknown>) : {};
    const unresolvedOnly = opts.unresolvedOnly === true;
    const staleThresholdMs =
      typeof opts.staleThresholdMs === 'number' && Number.isFinite(opts.staleThresholdMs)
        ? opts.staleThresholdMs
        : undefined;
    return { ok: true, claims: historyStore.listRecoveryClaims({ unresolvedOnly, staleThresholdMs }) };
  });

  ipcMain.handle('nova:swarm:reconcile-claim', (event, rawPayload: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, error: 'UNAUTHORIZED_SENDER' };
    if (!historyStore?.isAvailable()) {
      return { ok: false, error: historyStore?.getInitError() || 'HISTORY_UNAVAILABLE' };
    }
    if (!rawPayload || typeof rawPayload !== 'object') {
      return { ok: false, error: 'INVALID_RECONCILIATION_PAYLOAD' };
    }
    const p = rawPayload as Record<string, unknown>;
    if (
      typeof p.runId !== 'string' ||
      typeof p.taskId !== 'string' ||
      typeof p.claimId !== 'string' ||
      typeof p.expectedStatus !== 'string' ||
      typeof p.expectedUpdatedAt !== 'string' ||
      typeof p.outcome !== 'string' ||
      typeof p.reason !== 'string' ||
      typeof p.evidenceRef !== 'string' ||
      p.confirmed !== true
    ) {
      return { ok: false, error: 'INVALID_OR_UNCONFIRMED_RECONCILIATION' };
    }
    return historyStore.reconcileRecoveryClaim({
      runId: p.runId,
      taskId: p.taskId,
      claimId: p.claimId,
      expectedStatus: p.expectedStatus,
      expectedUpdatedAt: p.expectedUpdatedAt,
      outcome: p.outcome as ReconciliationOutcome,
      reason: p.reason,
      evidenceRef: p.evidenceRef,
      confirmed: true,
    });
  });

  ipcMain.handle('nova:swarm:start', async (event, goal: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, error: 'UNAUTHORIZED_SENDER' };
    if (typeof goal !== 'string' || !goal.trim()) {
      return { ok: false, error: 'INVALID_GOAL' };
    }
    if (activeOrchestrator) {
      return { ok: false, error: 'A Swarm run is already active or shutting down.' };
    }
    const started = swarmBroker.startRun(goal);
    if (!started.ok || !started.runId) return started;
    const runId = started.runId;
    historyStore?.saveRunStart({ runId, goal: goal.trim() });

    const { SwarmOrchestrator, SwarmMemoryBridge } = loadSwarmRuntime();
    const okBridge = await ensureNativeBridgeStarted();
    if (!okBridge) {
      swarmBroker.finishRun('FAILED', runId);
      return { ok: false, runId, error: 'NATIVE_BRIDGE_START_FAILED' };
    }

    const memoryBridge = backendAuth.getStatus().authenticated
      ? new SwarmMemoryBridge({
          baseUrl: 'http://127.0.0.1:8000',
          isAuthenticated: true,
          limit: 5,
          maxTextLength: 300,
          timeoutMs: 10_000,
          // Delegate through BackendAuthManager so 401 single-flight refresh & 403 non-refresh stay centralized
          fetchFn: (url: string | URL | Request, init?: RequestInit) => {
            const parsed = new URL(typeof url === 'string' ? url : url.toString());
            return backendAuth.fetchWithAuth(`${parsed.pathname}${parsed.search}`, init);
          },
        })
      : undefined;

    const secret = bridgeApprovalSecret!;
    const approvedTasks = new ApprovedTaskLedger();
    recentTraceEvents = [];
    const pushTraceToRenderer = (payload: Record<string, unknown>) => {
      recentTraceEvents.push(payload);
      if (recentTraceEvents.length > MAX_RECENT_TRACE_EVENTS) {
        recentTraceEvents.shift();
      }
      mainWindow?.webContents.send('nova:swarm:event', payload);
    };
    const orchestrator = new SwarmOrchestrator(
      () => bridgeServer?.getSessionSecret(),
      (ctx) => {
        // Mint single-use token only for operations explicitly approved by user (or explicit read-only probes)
        const isReadOnly =
          (ctx.capability === 'SYSTEM_CONTROL' && (ctx.action === 'GET_SYSTEM_INFO' || ctx.action === 'LIST_PROCESSES')) ||
          (ctx.capability === 'FILE_SYSTEM' && ctx.action === 'READ_TEXT_FILE');
        if (isReadOnly) {
          return mintApprovalTokenForMain(secret, ctx);
        }
        const ctxExt = ctx as typeof ctx & {
          callId?: string;
          toolName?: string;
          toolArguments?: Record<string, unknown>;
        };
        if (!ctxExt.callId || !ctxExt.toolName) return undefined;
        const taskId = ctxExt.callId.startsWith('call-') ? ctxExt.callId.slice(5) : ctxExt.callId;
        const argsHash = computeCanonicalArgsHash(ctxExt.toolName, ctxExt.toolArguments || {});
        if (!approvedTasks.consume(runId, taskId, argsHash)) return undefined;
        return mintApprovalTokenForMain(secret, ctx);
      },
      {
        approvalTimeoutMs: 60_000,
        maxTaskRetries: 2,
        useLocalLlmPlanner: true,
        allowDeterministicFallback: true,
        memoryBridge,
        persistVerifiedOutcomes: Boolean(memoryBridge),
        onTraceEvent: (tr) => {
          pushTraceToRenderer({
            sequence: tr.sequence,
            eventId: tr.eventId,
            runId,
            taskId: tr.taskId,
            agentId: tr.agentId,
            eventType: tr.eventType,
            wave: typeof tr.metadata?.wave === 'number' ? tr.metadata.wave : undefined,
            status: tr.status,
            message: tr.message,
            timestamp: tr.timestamp,
          });
        },
        approvalHandler: async (req) => {
          const argsHash = computeCanonicalArgsHash(req.toolName, req.toolArguments);
          emitCompanionState('approval_required', `Approval needed: ${req.title}`);
          const pendingPromise = swarmBroker.requestApproval({
            runId,
            taskId: req.taskId,
            title: req.title,
            toolName: req.toolName,
            toolArguments: req.toolArguments,
            reason: req.reason,
            agentId: req.agentId,
            agentName: req.agentName,
          });
          mainWindow?.webContents.send('nova:swarm:approval-request', {
            runId,
            taskId: req.taskId,
            title: req.title,
            toolName: req.toolName,
            toolArguments: req.toolArguments,
            argsHash,
            reason: req.reason,
            agentId: req.agentId,
            agentName: req.agentName,
            expiresAtMs: Date.now() + 60_000,
          });
          const approved = await pendingPromise;
          if (approved) {
            approvedTasks.record(runId, req.taskId, argsHash, 60_000);
          }
          return { approved };
        },
      }
    );
    activeOrchestrator = orchestrator;

    emitCompanionState('working', 'Running Swarm tasks');
    void orchestrator
      .executeSwarmGoal(goal.trim())
      .then((res) => {
        emitCompanionState(mapSwarmStatusToCompanionState(res.status), res.summary);
        pushTraceToRenderer({
          eventId: `done-${runId}`,
          runId,
          eventType:
            res.status === 'COMPLETED'
              ? 'RUN_COMPLETED'
              : res.status === 'CANCELLED'
                ? 'RUN_CANCELLED'
                : 'RUN_FAILED',
          status: res.status,
          message: res.summary,
          durationSeconds: res.durationSeconds,
          handoffCount: Array.isArray(res.handoffs) ? res.handoffs.length : 0,
          timestamp: new Date().toISOString(),
        });

        const traceItems = Array.isArray(res.trace) ? res.trace : [];
        const taskMap = new Map<string, PersistedSwarmTaskSummary>();
        for (const tr of traceItems) {
          if (!tr.taskId) continue;
          const existing = taskMap.get(tr.taskId) ?? {
            taskId: tr.taskId,
            title: tr.taskId,
            assignedAgentId: tr.agentId || '',
            assignedAgentName: tr.agentId || '',
            toolName: typeof tr.metadata?.toolName === 'string' ? tr.metadata.toolName : undefined,
            dependencies: Array.isArray(tr.metadata?.dependencies)
              ? (tr.metadata.dependencies as string[])
              : [],
            state: 'WAITING',
            sideEffecting: isSideEffectingTool(
              typeof tr.metadata?.toolName === 'string' ? tr.metadata.toolName : undefined
            ),
          };
          if (tr.eventType === 'AGENT_ASSIGNED') {
            existing.assignedAgentId = tr.agentId || existing.assignedAgentId;
            if (typeof tr.metadata?.toolName === 'string') {
              existing.toolName = tr.metadata.toolName;
              existing.sideEffecting = isSideEffectingTool(tr.metadata.toolName);
            }
            if (Array.isArray(tr.metadata?.dependencies)) {
              existing.dependencies = tr.metadata.dependencies as string[];
            }
          } else if (tr.eventType === 'VERIFICATION_RESULT') {
            existing.verificationStatus =
              typeof tr.metadata?.verificationStatus === 'string'
                ? tr.metadata.verificationStatus
                : undefined;
          } else if (tr.eventType === 'TASK_COMPLETED') {
            existing.state = 'COMPLETED';
          } else if (tr.eventType === 'TASK_FAILED' || tr.eventType === 'TASK_TIMEOUT' || tr.eventType === 'TASK_BLOCKED') {
            existing.state = 'FAILED';
            if (typeof tr.metadata?.errorReason === 'string') {
              existing.errorReason = tr.metadata.errorReason;
            }
          } else if (tr.eventType === 'TASK_CANCELLED') {
            existing.state = 'CANCELLED';
            existing.errorReason = 'RUN_CANCELLED';
          }
          taskMap.set(tr.taskId, existing);
        }
        const persistedTasks = Array.from(taskMap.values());
        const tasksCompleted = persistedTasks.filter((t) => t.state === 'COMPLETED').length;
        const finalStatus: PersistedSwarmRunStatus =
          res.status === 'COMPLETED'
            ? 'COMPLETED'
            : res.status === 'CANCELLED'
              ? 'CANCELLED'
              : 'FAILED';
        historyStore?.finalizeRun({
          runId,
          swarmId: res.swarmId,
          missionId: res.missionId,
          goal: goal.trim(),
          status: finalStatus,
          durationSeconds: res.durationSeconds,
          tasksCompleted,
          totalTasks: persistedTasks.length,
          executionWaves: res.executionWaves ?? [],
          tasks: persistedTasks,
          handoffs: res.handoffs ?? [],
          trace: traceItems,
          summary: res.summary,
          failureReason: finalStatus === 'FAILED' ? res.summary : undefined,
        });

        swarmBroker.finishRun(
          res.status === 'COMPLETED' ? 'COMPLETED' : res.status === 'CANCELLED' ? 'CANCELLED' : 'FAILED',
          runId
        );
      })
      .catch(() => {
        emitCompanionState('error', 'Swarm execution failed');
        mainWindow?.webContents.send('nova:swarm:event', {
          eventId: `err-${Date.now()}`,
          runId,
          status: 'FAILED',
          message: 'Swarm execution failed in main process.',
        });
        historyStore?.finalizeRun({
          runId,
          goal: goal.trim(),
          status: 'FAILED',
          tasksCompleted: 0,
          totalTasks: 0,
          failureReason: 'MAIN_PROCESS_EXCEPTION',
        });
        swarmBroker.finishRun('FAILED', runId);
      })
      .finally(() => {
        approvedTasks.clear();
        if (activeOrchestrator === orchestrator) {
          activeOrchestrator = null;
        }
      });

    return { ok: true, runId };
  });

  ipcMain.handle('nova:swarm:cancel', (event, runId: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, error: 'UNAUTHORIZED_SENDER' };
    activeOrchestrator?.cancelSwarm();
    emitCompanionState('idle', 'Cancelled');
    return swarmBroker.cancelRun(typeof runId === 'string' ? runId : undefined);
  });

  ipcMain.handle('nova:swarm:approve', (event, payload: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, error: 'UNAUTHORIZED_SENDER' };
    if (!payload || typeof payload !== 'object') return { ok: false, error: 'INVALID_PAYLOAD' };
    const p = payload as Record<string, unknown>;
    if (
      typeof p.runId !== 'string' ||
      typeof p.taskId !== 'string' ||
      typeof p.argsHash !== 'string' ||
      typeof p.approved !== 'boolean'
    ) {
      return { ok: false, error: 'INVALID_APPROVAL_FIELDS' };
    }
    return swarmBroker.submitDecision({
      runId: p.runId,
      taskId: p.taskId,
      argsHash: p.argsHash,
      approved: p.approved,
    });
  });

  // ===========================================================================
  // V1.6.1 Authenticated Conversation Persistence IPC (BackendAuthManager only)
  // ===========================================================================
  const CONV_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const invokeConvApi = async (apiPath: string, init?: RequestInit) => {
    if (!backendAuth.getStatus().authenticated) {
      return { ok: false, status: 401, error: 'UNAUTHENTICATED' };
    }
    try {
      const res = await backendAuth.fetchWithAuth(apiPath, init);
      if (res.status === 204) {
        return { ok: true, status: 204 };
      }
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        return { ok: false, status: res.status, error: `HTTP_${res.status}` };
      }
      return { ok: true, status: res.status, data };
    } catch {
      return { ok: false, status: 0, error: 'BACKEND_UNAVAILABLE' };
    }
  };

  ipcMain.handle('nova:conversations:list', async (event, options?: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, status: 403, error: 'UNAUTHORIZED_SENDER' };
    let limit = 50;
    let offset = 0;
    if (options && typeof options === 'object') {
      const opts = options as Record<string, unknown>;
      if (typeof opts.limit === 'number' && Number.isFinite(opts.limit)) {
        limit = Math.max(1, Math.min(100, Math.floor(opts.limit)));
      }
      if (typeof opts.offset === 'number' && Number.isFinite(opts.offset)) {
        offset = Math.max(0, Math.floor(opts.offset));
      }
    }
    return invokeConvApi(`/api/v1/conversations?limit=${limit}&offset=${offset}`, { method: 'GET' });
  });

  ipcMain.handle('nova:conversations:search', async (event, payload?: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, status: 403, error: 'UNAUTHORIZED_SENDER' };
    if (!payload || typeof payload !== 'object') {
      return { ok: false, status: 400, error: 'INVALID_QUERY' };
    }
    const p = payload as Record<string, unknown>;
    const q = typeof p.query === 'string' ? p.query.trim().slice(0, 200) : '';
    if (!q) return { ok: true, status: 200, data: [] };
    const limit =
      typeof p.limit === 'number' && Number.isFinite(p.limit)
        ? Math.max(1, Math.min(50, Math.floor(p.limit)))
        : 20;
    return invokeConvApi(
      `/api/v1/conversations/search?q=${encodeURIComponent(q)}&limit=${limit}`,
      { method: 'GET' }
    );
  });

  ipcMain.handle('nova:conversations:create', async (event, payload: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, status: 403, error: 'UNAUTHORIZED_SENDER' };
    const title =
      payload && typeof payload === 'object' && typeof (payload as Record<string, unknown>).title === 'string'
        ? ((payload as Record<string, unknown>).title as string).trim().slice(0, 255)
        : '';
    if (!title) return { ok: false, status: 400, error: 'INVALID_TITLE' };
    return invokeConvApi('/api/v1/conversations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    });
  });

  ipcMain.handle('nova:conversations:get-messages', async (event, conversationId: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, status: 403, error: 'UNAUTHORIZED_SENDER' };
    if (typeof conversationId !== 'string' || !CONV_UUID_RE.test(conversationId)) {
      return { ok: false, status: 400, error: 'INVALID_CONVERSATION_ID' };
    }
    return invokeConvApi(`/api/v1/conversations/${conversationId}/messages?limit=100&offset=0`, {
      method: 'GET',
    });
  });

  ipcMain.handle('nova:conversations:add-message', async (event, payload: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, status: 403, error: 'UNAUTHORIZED_SENDER' };
    if (!payload || typeof payload !== 'object') return { ok: false, status: 400, error: 'INVALID_PAYLOAD' };
    const p = payload as Record<string, unknown>;
    const conversationId = typeof p.conversationId === 'string' ? p.conversationId : '';
    const role = typeof p.role === 'string' ? p.role.trim().toLowerCase() : '';
    const content = typeof p.content === 'string' ? p.content : '';
    if (!CONV_UUID_RE.test(conversationId)) {
      return { ok: false, status: 400, error: 'INVALID_CONVERSATION_ID' };
    }
    if (!['user', 'assistant', 'system'].includes(role) || !content.trim()) {
      return { ok: false, status: 400, error: 'INVALID_MESSAGE' };
    }
    return invokeConvApi(`/api/v1/conversations/${conversationId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role, content }),
    });
  });

  ipcMain.handle('nova:conversations:rename', async (event, payload: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, status: 403, error: 'UNAUTHORIZED_SENDER' };
    if (!payload || typeof payload !== 'object') return { ok: false, status: 400, error: 'INVALID_PAYLOAD' };
    const p = payload as Record<string, unknown>;
    const conversationId = typeof p.conversationId === 'string' ? p.conversationId : '';
    const title = typeof p.title === 'string' ? p.title.trim().slice(0, 255) : '';
    if (!CONV_UUID_RE.test(conversationId) || !title) {
      return { ok: false, status: 400, error: 'INVALID_RENAME_PAYLOAD' };
    }
    return invokeConvApi(`/api/v1/conversations/${conversationId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    });
  });

  ipcMain.handle('nova:conversations:delete', async (event, conversationId: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, status: 403, error: 'UNAUTHORIZED_SENDER' };
    if (typeof conversationId !== 'string' || !CONV_UUID_RE.test(conversationId)) {
      return { ok: false, status: 400, error: 'INVALID_CONVERSATION_ID' };
    }
    return invokeConvApi(`/api/v1/conversations/${conversationId}`, { method: 'DELETE' });
  });

  // ===========================================================================
  // V1.6.8.1 Authenticated Knowledge Document IPC (BackendAuthManager only)
  // ===========================================================================
  const RAG_DOC_ID_RE = /^doc_[0-9a-f]{32}$/i;
  const invokeRagApi = async (apiPath: string, init?: RequestInit) => {
    if (!backendAuth.getStatus().authenticated) {
      return { ok: false, status: 401, error: 'UNAUTHENTICATED', message: 'Sign in to access your documents.' };
    }
    try {
      const res = await backendAuth.fetchWithAuth(apiPath, init);
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const detail = data && typeof data === 'object' ? (data as Record<string, unknown>).detail : null;
        let code = `HTTP_${res.status}`;
        let message = 'Request failed.';
        if (detail && typeof detail === 'object') {
          const d = detail as Record<string, unknown>;
          if (typeof d.code === 'string') code = d.code;
          if (typeof d.message === 'string') message = d.message;
        } else if (typeof detail === 'string') {
          message = detail;
        }
        return { ok: false, status: res.status, error: code, message };
      }
      return { ok: true, status: res.status, data };
    } catch {
      return { ok: false, status: 0, error: 'BACKEND_UNAVAILABLE', message: 'Unable to reach Nova backend.' };
    }
  };

  ipcMain.handle('nova:rag:list-documents', async (event, options?: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, status: 403, error: 'UNAUTHORIZED_SENDER' };
    const params = new URLSearchParams();
    if (options && typeof options === 'object') {
      const opts = options as Record<string, unknown>;
      if (typeof opts.workspace === 'string' && opts.workspace.trim()) {
        params.set('workspace', opts.workspace.trim().slice(0, 128));
      }
      if (typeof opts.limit === 'number' && Number.isFinite(opts.limit)) {
        params.set('limit', String(Math.max(1, Math.min(500, Math.floor(opts.limit)))));
      }
    }
    const qs = params.toString();
    return invokeRagApi(`/api/v1/rag/documents${qs ? `?${qs}` : ''}`, { method: 'GET' });
  });

  ipcMain.handle('nova:rag:get-document', async (event, docId: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, status: 403, error: 'UNAUTHORIZED_SENDER' };
    if (typeof docId !== 'string' || !RAG_DOC_ID_RE.test(docId)) {
      return { ok: false, status: 400, error: 'INVALID_DOCUMENT_ID' };
    }
    return invokeRagApi(`/api/v1/rag/documents/${docId}`, { method: 'GET' });
  });

  ipcMain.handle('nova:rag:ingest-document', async (event, payload: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, status: 403, error: 'UNAUTHORIZED_SENDER' };
    if (!payload || typeof payload !== 'object') {
      return { ok: false, status: 400, error: 'INVALID_PAYLOAD' };
    }
    const p = payload as Record<string, unknown>;
    const filename = typeof p.filename === 'string' ? p.filename.trim().slice(0, 255) : '';
    if (!filename) return { ok: false, status: 400, error: 'INVALID_FILENAME' };
    const body: Record<string, unknown> = {
      filename,
      workspace: typeof p.workspace === 'string' && p.workspace.trim() ? p.workspace.trim().slice(0, 128) : 'Nova',
    };
    if (typeof p.title === 'string' && p.title.trim()) body.title = p.title.trim().slice(0, 255);
    if (typeof p.content_text === 'string') body.content_text = p.content_text;
    if (typeof p.content_base64 === 'string') body.content_base64 = p.content_base64;
    if (typeof body.content_text !== 'string' && typeof body.content_base64 !== 'string') {
      return { ok: false, status: 400, error: 'EMPTY_PAYLOAD' };
    }
    return invokeRagApi('/api/v1/rag/documents/ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  });

  ipcMain.handle('nova:rag:delete-document', async (event, docId: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, status: 403, error: 'UNAUTHORIZED_SENDER' };
    if (typeof docId !== 'string' || !RAG_DOC_ID_RE.test(docId)) {
      return { ok: false, status: 400, error: 'INVALID_DOCUMENT_ID' };
    }
    return invokeRagApi(`/api/v1/rag/documents/${docId}`, { method: 'DELETE' });
  });

  ipcMain.handle('nova:rag:search-documents', async (event, payload: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, status: 403, error: 'UNAUTHORIZED_SENDER' };
    if (!payload || typeof payload !== 'object') {
      return { ok: false, status: 400, error: 'INVALID_PAYLOAD' };
    }
    const p = payload as Record<string, unknown>;
    const query = typeof p.query === 'string' ? p.query.trim().slice(0, 500) : '';
    if (!query) return { ok: false, status: 400, error: 'INVALID_QUERY' };
    const body: Record<string, unknown> = {
      query,
      workspace: typeof p.workspace === 'string' && p.workspace.trim() ? p.workspace.trim().slice(0, 128) : 'Nova',
      limit: typeof p.limit === 'number' && Number.isFinite(p.limit) ? Math.max(1, Math.min(20, Math.floor(p.limit))) : 5,
    };
    if (typeof p.min_similarity === 'number' && Number.isFinite(p.min_similarity)) {
      body.min_similarity = Math.max(0, Math.min(1, p.min_similarity));
    }
    return invokeRagApi('/api/v1/rag/documents/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  });
}

app.whenReady().then(() => {
  const configPath = path.join(app.getPath('userData'), 'companion-shortcuts.json');
  shortcutManager = new CompanionShortcutManager(
    globalShortcut,
    configPath,
    handleCompanionShortcutTrigger
  );
  shortcutManager.loadConfig();

  historyStore = new SwarmHistoryStore();
  if (historyStore.isAvailable()) {
    try {
      const { SwarmAgentSelector } = loadSwarmRuntime();
      const roster = SwarmAgentSelector
        ? new SwarmAgentSelector().getAvailableRoster().map((a) => ({
            agentId: a.agentId,
            tools: a.tools,
            isAvailable: a.isAvailable,
          }))
        : undefined;
      historyStore.markInterruptedRuns(roster);
    } catch {
      historyStore.markInterruptedRuns();
    }
  }

  registerIpcHandlers();
  void ensureNativeBridgeStarted();
  mainWindow = createMainWindow();
  shortcutManager.registerCurrent();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
});

app.on('will-quit', () => {
  cancelAllInferenceStreams();
  backendAuth.dispose();
  if (companionWindow && !companionWindow.isDestroyed()) {
    companionWindow.destroy();
    companionWindow = null;
  }
  activeOrchestrator?.cancelSwarm();
  historyStore?.dispose();
  historyStore = null;
  swarmBroker.dispose();
  if (bridgeServer) {
    void bridgeServer.stop();
    bridgeServer = null;
    bridgeStarted = false;
  }
  shortcutManager?.dispose();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
