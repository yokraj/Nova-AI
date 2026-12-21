import { execFile } from 'child_process';
import path from 'path';
import fs from 'fs';
import os from 'os';

export interface WindowInfo {
  processName: string;
  title: string;
  handle?: string;
  processId?: number;
  bounds?: { x: number; y: number; width: number; height: number };
}

export class WindowsNativeHelper {
  private protectedProcesses = new Set([
    'explorer',
    'explorer.exe',
    'lsass',
    'lsass.exe',
    'csrss',
    'csrss.exe',
    'svchost',
    'svchost.exe',
    'smss',
    'smss.exe',
    'services',
    'services.exe',
    'wininit',
    'wininit.exe',
    'system',
    'system idle process',
    'registry',
    'dwm',
    'dwm.exe',
    'winlogon',
    'winlogon.exe',
    'fontdrvhost',
    'fontdrvhost.exe',
    'spoolsv',
    'spoolsv.exe',
    'memory compression',
    'audiodg',
    'audiodg.exe',
  ]);

  public isProtectedProcess(name: string): boolean {
    const raw = (name || '').toLowerCase().trim();
    if (!raw || raw.length < 2 || /[*?]/.test(raw)) return true;
    const base = raw.split(/[\\/]/).pop() || raw;
    const stem = base.replace(/\.exe$/i, '');
    return (
      this.protectedProcesses.has(raw) ||
      this.protectedProcesses.has(base) ||
      this.protectedProcesses.has(stem) ||
      this.protectedProcesses.has(`${stem}.exe`)
    );
  }

  private elevatedApps = [
    'regedit',
    'regedit.exe',
    'mmc',
    'mmc.exe',
    'taskmgr',
    'taskmgr.exe',
    'diskmgmt.msc',
    'cmd_admin',
    'powershell_admin',
  ];

  public isElevatedApplication(nameOrAlias: string): boolean {
    const lower = (nameOrAlias || '').toLowerCase().trim();
    return this.elevatedApps.some((a) => lower.includes(a));
  }

  private resolveWin32WrapperContext(): { pythonExe: string; scriptPath: string } | null {
    const rawRoot = process.env.NOVA_WORKSPACE_ROOT || path.resolve(__dirname, '../../../../../../');
    const scriptPath = path.join(
      rawRoot,
      'apps',
      'backend',
      'app',
      'ai',
      'desktop_automation',
      'win32_api_wrapper.py'
    );
    if (!fs.existsSync(scriptPath)) {
      return null;
    }

    const candidates = [
      process.env.NOVA_PYTHON_EXE,
      path.join(rawRoot, 'apps', 'backend', '.venv', 'Scripts', 'python.exe'),
      path.join(rawRoot, 'apps', 'backend', '.venv-stt', 'Scripts', 'python.exe'),
    ].filter((p): p is string => Boolean(p && p.trim()));

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return { pythonExe: candidate, scriptPath };
      }
    }
    return { pythonExe: 'python', scriptPath };
  }

  private runWin32Action(
    action: string,
    params: Record<string, unknown> = {},
    timeoutMs = 8000
  ): Promise<any | null> {
    const ctx = this.resolveWin32WrapperContext();
    if (!ctx) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      execFile(
        ctx.pythonExe,
        [ctx.scriptPath],
        {
          shell: false,
          timeout: timeoutMs,
          env: {
            ...process.env,
            NOVA_WIN32_PAYLOAD: JSON.stringify({ action, params }),
          },
        },
        (error, stdout) => {
          if (!stdout) {
            resolve(null);
            return;
          }
          try {
            const parsed = JSON.parse(stdout.trim());
            resolve(parsed);
          } catch {
            resolve(error ? null : { status: 'FAILED' });
          }
        }
      );
    });
  }

  async isCurrentProcessElevated(): Promise<boolean> {
    const res = await this.runWin32Action('is_current_elevated');
    return Boolean(res?.status === 'COMPLETED' && res?.elevated === true);
  }

  async isProcessElevated(procNameOrId: string | number): Promise<boolean> {
    const res = await this.runWin32Action('is_process_elevated', { target: procNameOrId });
    return Boolean(res?.status === 'COMPLETED' && res?.elevated === true);
  }

  async launchElevatedProcess(_executableOrCmd: string): Promise<boolean> {
    // Elevation from unprivileged automation is prohibited in Phase 0
    return false;
  }

  async mouseMove(x: number, y: number): Promise<boolean> {
    const res = await this.runWin32Action('mouse_move', {
      x: Math.round(x),
      y: Math.round(y),
    });
    return res?.status === 'COMPLETED';
  }

  async mouseClick(
    x?: number,
    y?: number,
    button: 'left' | 'right' | 'middle' = 'left',
    doubleClick = false,
    scrollDelta = 0
  ): Promise<boolean> {
    const res = await this.runWin32Action('mouse_click', {
      x: x !== undefined ? Math.round(x) : null,
      y: y !== undefined ? Math.round(y) : null,
      button,
      doubleClick,
      scrollDelta: Math.round(scrollDelta),
    });
    return res?.status === 'COMPLETED';
  }

  async keyboardType(text: string): Promise<boolean> {
    if (!text) return true;
    const res = await this.runWin32Action('keyboard_type', { text, delayMs: 5 });
    return res?.status === 'COMPLETED';
  }

  async keyboardPress(keyName: string): Promise<boolean> {
    if (!keyName) return true;
    const res = await this.runWin32Action('keyboard_press', { keyName });
    return res?.status === 'COMPLETED';
  }

  async keyboardCombination(keys: string[]): Promise<boolean> {
    if (!keys || keys.length === 0) return true;
    const res = await this.runWin32Action('keyboard_combination', { keys });
    return res?.status === 'COMPLETED';
  }

  async clipboardGet(): Promise<string> {
    const res = await this.runWin32Action('clipboard_get');
    return typeof res?.text === 'string' ? res.text : '';
  }

  async clipboardSet(text: string): Promise<boolean> {
    const res = await this.runWin32Action('clipboard_set', { textPayload: undefined, text: text ?? '' });
    return res?.status === 'COMPLETED';
  }

  async captureScreenshot(): Promise<{ width: number; height: number; filePath: string } | null> {
    const outDir = path.join(os.tmpdir(), 'nova_screenshots');
    if (!fs.existsSync(outDir)) {
      fs.mkdirSync(outDir, { recursive: true });
    }
    const targetFile = path.join(outDir, `shot_${Date.now()}.png`);
    const res = await this.runWin32Action('capture_screenshot', { destPath: targetFile });
    if (res?.status === 'COMPLETED' && res?.filePath) {
      return {
        width: Number(res.width) || 1920,
        height: Number(res.height) || 1080,
        filePath: String(res.filePath),
      };
    }
    return null;
  }

  async getActiveWindow(): Promise<WindowInfo | null> {
    const res = await this.runWin32Action('get_active_window');
    const win = res?.window;
    if (res?.status === 'COMPLETED' && win) {
      return {
        processName: win.executable_name || 'unknown.exe',
        title: win.title || 'Foreground Window',
        handle: win.handle,
        processId: Number(win.process_id) || 0,
        bounds: win.bounds
          ? {
              x: Number(win.bounds.left) || 0,
              y: Number(win.bounds.top) || 0,
              width: Number(win.bounds.width) || 0,
              height: Number(win.bounds.height) || 0,
            }
          : undefined,
      };
    }
    return null;
  }

  async getWindowList(): Promise<WindowInfo[]> {
    const res = await this.runWin32Action('list_windows');
    if (res?.status === 'COMPLETED' && Array.isArray(res?.windows)) {
      return res.windows
        .filter((w: any) => w?.title)
        .map((w: any) => ({
          processName: w.processName || 'app.exe',
          title: String(w.title),
          handle: w.hwnd,
          processId: Number(w.pid) || 0,
        }));
    }
    return [];
  }

  async focusWindow(targetNameOrTitle: string): Promise<boolean> {
    if (!targetNameOrTitle || /[*?]/.test(targetNameOrTitle)) return false;
    const cleanTarget = targetNameOrTitle.trim();
    if (!cleanTarget) return false;
    const res = await this.runWin32Action('focus_window', { target: cleanTarget });
    return res?.status === 'COMPLETED';
  }

  async setWindowState(targetNameOrTitle: string, state: 'MINIMIZE' | 'MAXIMIZE' | 'RESTORE' | 'CLOSE'): Promise<boolean> {
    if (!targetNameOrTitle || /[*?]/.test(targetNameOrTitle)) return false;
    const cleanTarget = targetNameOrTitle.trim().replace(/\.exe$/i, '');
    if (cleanTarget.length < 2 || this.isProtectedProcess(cleanTarget)) {
      return false;
    }
    const res = await this.runWin32Action('set_window_state', { target: cleanTarget, state });
    return res?.status === 'COMPLETED';
  }
}

