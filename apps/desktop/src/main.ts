import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, globalShortcut, ipcMain } from 'electron';
import { CompanionShortcutManager } from './shortcutManager';

let mainWindow: BrowserWindow | null = null;
let shortcutManager: CompanionShortcutManager | null = null;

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
  shortcutManager?.dispose();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
