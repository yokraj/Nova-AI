import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, globalShortcut, ipcMain } from 'electron';
import { CompanionShortcutManager } from './shortcutManager';
import { BackendAuthManager } from './backendAuthManager';
import { ApprovedTaskLedger, computeCanonicalArgsHash, SwarmApprovalBroker } from './swarmRunner';
import type { SwarmRuntimeModule } from './swarmRuntimeTypes';

let mainWindow: BrowserWindow | null = null;
let companionWindow: BrowserWindow | null = null;
let shortcutManager: CompanionShortcutManager | null = null;
const swarmBroker = new SwarmApprovalBroker();
const backendAuth = new BackendAuthManager();
let bridgeServer: InstanceType<SwarmRuntimeModule['NativeBridgeServer']> | null = null;
let bridgeApprovalSecret: string | null = null;
let bridgeStarted = false;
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
  const initialHash = backendAuth.getStatus().authenticated ? '/' : '/auth';
  if (target.file) {
    void win.loadFile(target.file, { hash: initialHash });
  } else if (target.url) {
    void win.loadURL(`${target.url}#${initialHash}`);
  }

  // Main-process navigation guard: bounce unauthenticated in-page hash navigation back to #/auth
  win.webContents.on('did-navigate-in-page', (_event, url) => {
    if (backendAuth.getStatus().authenticated) return;
    const hashIndex = url.indexOf('#');
    const hash = hashIndex >= 0 ? url.slice(hashIndex) : '';
    if (hash === '#/auth' || hash.startsWith('#/auth?')) return;
    if (target.file) {
      void win.loadFile(target.file, { hash: '/auth' });
    } else if (target.url) {
      void win.loadURL(`${target.url}#/auth`);
    }
  });

  win.on('closed', () => {
    mainWindow = null;
  });

  return win;
}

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
    return backendAuth.getStatus();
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

  ipcMain.handle('nova:swarm:get-state', (event) => {
    if (!isAuthorizedSender(event)) return { ok: false, error: 'UNAUTHORIZED_SENDER' };
    return { ok: true, ...swarmBroker.getState(), trace: recentTraceEvents };
  });

  ipcMain.handle('nova:swarm:start', async (event, goal: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, error: 'UNAUTHORIZED_SENDER' };
    if (typeof goal !== 'string' || !goal.trim()) {
      return { ok: false, error: 'INVALID_GOAL' };
    }
    const started = swarmBroker.startRun(goal);
    if (!started.ok || !started.runId) return started;
    const runId = started.runId;

    const { NativeBridgeServer, SwarmOrchestrator, SwarmMemoryBridge } = loadSwarmRuntime();
    if (!bridgeServer) {
      bridgeApprovalSecret = crypto.randomBytes(32).toString('hex');
      bridgeServer = new NativeBridgeServer({ approvalSecret: bridgeApprovalSecret });
    }
    if (!bridgeStarted) {
      bridgeStarted = await bridgeServer.start(3001);
      if (!bridgeStarted) {
        swarmBroker.finishRun('FAILED');
        return { ok: false, runId, error: 'NATIVE_BRIDGE_START_FAILED' };
      }
    }

    const memoryBridge = backendAuth.getStatus().authenticated
      ? new SwarmMemoryBridge({
          baseUrl: 'http://127.0.0.1:8000',
          limit: 5,
          maxTextLength: 300,
          timeoutMs: 2000,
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
        memoryBridge,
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
        swarmBroker.finishRun(res.status === 'COMPLETED' ? 'COMPLETED' : 'FAILED');
      })
      .catch(() => {
        emitCompanionState('error', 'Swarm execution failed');
        mainWindow?.webContents.send('nova:swarm:event', {
          eventId: `err-${Date.now()}`,
          runId,
          status: 'FAILED',
          message: 'Swarm execution failed in main process.',
        });
        swarmBroker.finishRun('FAILED');
      })
      .finally(() => {
        approvedTasks.clear();
        activeOrchestrator = null;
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
}

app.whenReady().then(() => {
  const configPath = path.join(app.getPath('userData'), 'companion-shortcuts.json');
  shortcutManager = new CompanionShortcutManager(
    globalShortcut,
    configPath,
    handleCompanionShortcutTrigger
  );
  shortcutManager.loadConfig();

  registerIpcHandlers();
  mainWindow = createMainWindow();
  shortcutManager.registerCurrent();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
});

app.on('will-quit', () => {
  backendAuth.dispose();
  if (companionWindow && !companionWindow.isDestroyed()) {
    companionWindow.destroy();
    companionWindow = null;
  }
  activeOrchestrator?.cancelSwarm();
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
