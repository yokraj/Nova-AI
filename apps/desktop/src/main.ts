import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, globalShortcut, ipcMain } from 'electron';
import { CompanionShortcutManager } from './shortcutManager';
import { computeCanonicalArgsHash, SwarmApprovalBroker } from './swarmRunner';
import type { SwarmRuntimeModule } from './swarmRuntimeTypes';

let mainWindow: BrowserWindow | null = null;
let shortcutManager: CompanionShortcutManager | null = null;
const swarmBroker = new SwarmApprovalBroker();
let bridgeServer: InstanceType<SwarmRuntimeModule['NativeBridgeServer']> | null = null;
let bridgeApprovalSecret: string | null = null;
let bridgeStarted = false;
let activeOrchestrator: InstanceType<SwarmRuntimeModule['SwarmOrchestrator']> | null = null;

function loadSwarmRuntime(): SwarmRuntimeModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require(path.join(__dirname, 'swarmRuntime.cjs')) as SwarmRuntimeModule;
}

const TOOL_TO_CAP_ACTION: Record<string, string> = {
  'system.get_info': 'SYSTEM_CONTROL:GET_SYSTEM_INFO',
  'system.process_list': 'SYSTEM_CONTROL:LIST_PROCESSES',
  'filesystem.create_directory': 'FILE_SYSTEM:CREATE_DIRECTORY',
  'filesystem.create_file': 'FILE_SYSTEM:CREATE_FILE',
  'filesystem.write_file': 'FILE_SYSTEM:WRITE_TEXT_FILE',
  'filesystem.read_file': 'FILE_SYSTEM:READ_TEXT_FILE',
};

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
  if (target.file) {
    void win.loadFile(target.file);
  } else if (target.url) {
    void win.loadURL(target.url);
  }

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
    return Boolean(mainWindow && !mainWindow.isDestroyed() && event.senderFrame === mainWindow.webContents.mainFrame);
  };

  ipcMain.handle('nova:swarm:get-state', (event) => {
    if (!isAuthorizedSender(event)) return { ok: false, error: 'UNAUTHORIZED_SENDER' };
    return { ok: true, ...swarmBroker.getState() };
  });

  ipcMain.handle('nova:swarm:start', async (event, goal: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, error: 'UNAUTHORIZED_SENDER' };
    if (typeof goal !== 'string' || !goal.trim()) {
      return { ok: false, error: 'INVALID_GOAL' };
    }
    const started = swarmBroker.startRun(goal);
    if (!started.ok || !started.runId) return started;
    const runId = started.runId;

    const { NativeBridgeServer, SwarmOrchestrator } = loadSwarmRuntime();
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

    const secret = bridgeApprovalSecret!;
    const approvedTasks = new Set<string>();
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
        const taskKey = `${ctx.capability}:${ctx.action}`;
        if (!approvedTasks.has(taskKey)) return undefined;
        approvedTasks.delete(taskKey);
        return mintApprovalTokenForMain(secret, ctx);
      },
      {
        approvalTimeoutMs: 60_000,
        maxTaskRetries: 2,
        approvalHandler: async (req) => {
          const argsHash = computeCanonicalArgsHash(req.toolName, req.toolArguments);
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
            approvedTasks.add(TOOL_TO_CAP_ACTION[req.toolName] ?? req.toolName);
          }
          return { approved };
        },
      }
    );
    activeOrchestrator = orchestrator;

    void orchestrator
      .executeSwarmGoal(goal.trim())
      .then((res) => {
        for (const ev of res.eventHistory || []) {
          mainWindow?.webContents.send('nova:swarm:event', {
            eventId: ev.eventId,
            runId,
            status: ev.status,
            message: ev.message,
          });
        }
        mainWindow?.webContents.send('nova:swarm:event', {
          eventId: `done-${Date.now()}`,
          runId,
          status: res.status,
          message: res.summary,
        });
        swarmBroker.finishRun(res.status === 'COMPLETED' ? 'COMPLETED' : 'FAILED');
      })
      .catch(() => {
        mainWindow?.webContents.send('nova:swarm:event', {
          eventId: `err-${Date.now()}`,
          runId,
          status: 'FAILED',
          message: 'Swarm execution failed in main process.',
        });
        swarmBroker.finishRun('FAILED');
      })
      .finally(() => {
        activeOrchestrator = null;
      });

    return { ok: true, runId };
  });

  ipcMain.handle('nova:swarm:cancel', (event, runId: unknown) => {
    if (!isAuthorizedSender(event)) return { ok: false, error: 'UNAUTHORIZED_SENDER' };
    activeOrchestrator?.cancelSwarm();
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
