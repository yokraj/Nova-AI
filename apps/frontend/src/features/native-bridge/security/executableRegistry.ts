import os from 'os';
import path from 'path';
import { WindowsApplicationDiscovery } from '../services/windowsApplicationDiscovery';


export interface TrustedExecutable {
  id: string;
  name: string;
  aliases: string[];
  windowsCommand: string;
  processNames: string[];
  source?: string;
  confidence?: number;
}

export class ExecutableRegistry {
  private discovery = new WindowsApplicationDiscovery();
  private trustedMap = new Map<string, TrustedExecutable>([
    [
      'VS_CODE',
      {
        id: 'VS_CODE',
        name: 'Visual Studio Code',
        aliases: ['vs code', 'visual studio code', 'code', 'vscode'],
        windowsCommand: 'code',
        processNames: ['Code.exe', 'code.exe'],
      },
    ],
    [
      'CHROME',
      {
        id: 'CHROME',
        name: 'Google Chrome',
        aliases: ['chrome', 'google chrome', 'browser'],
        windowsCommand: 'chrome',
        processNames: ['chrome.exe', 'Chrome.exe'],
      },
    ],
    [
      'SPOTIFY',
      {
        id: 'SPOTIFY',
        name: 'Spotify',
        aliases: ['spotify', 'spotify music', 'music player', 'spotify.exe'],
        windowsCommand: 'spotify',
        processNames: ['Spotify.exe', 'spotify.exe'],
      },
    ],
    [
      'NOTEPAD',
      {
        id: 'NOTEPAD',
        name: 'Notepad',
        aliases: ['notepad', 'text editor', 'notes', 'notepad.exe'],
        windowsCommand: 'notepad',
        processNames: ['Notepad.exe', 'notepad.exe'],
      },
    ],
    [
      'CALCULATOR',
      {
        id: 'CALCULATOR',
        name: 'Calculator',
        aliases: ['calc', 'calculator', 'math', 'calc.exe'],
        windowsCommand: 'calc',
        processNames: ['CalculatorApp.exe', 'calc.exe', 'Calculator.exe'],
      },
    ],
    [
      'EXPLORER',
      {
        id: 'EXPLORER',
        name: 'File Explorer',
        aliases: ['explorer', 'file explorer', 'explorer.exe'],
        windowsCommand: 'explorer',
        processNames: ['explorer.exe'],
      },
    ],
    [
      'MSEDGE',
      {
        id: 'MSEDGE',
        name: 'Microsoft Edge',
        aliases: ['msedge', 'edge', 'microsoft edge', 'msedge.exe'],
        windowsCommand: 'msedge',
        processNames: ['msedge.exe'],
      },
    ],
  ]);

  private disallowedInterpreters = new Set([
    'cmd',
    'cmd.exe',
    'powershell',
    'powershell.exe',
    'pwsh',
    'pwsh.exe',
    'powershell_ise',
    'powershell_ise.exe',
    'wt',
    'wt.exe',
    'windowsterminal',
    'windowsterminal.exe',
    'terminal',
    'windows terminal',
    'command prompt',
    'bash',
    'bash.exe',
    'sh',
    'sh.exe',
    'wsl',
    'wsl.exe',
    'wscript',
    'wscript.exe',
    'cscript',
    'cscript.exe',
    'mshta',
    'mshta.exe',
    'regsvr32',
    'regsvr32.exe',
    'rundll32',
    'rundll32.exe',
    'conhost',
    'conhost.exe',
    'python',
    'python.exe',
    'python3',
    'python3.exe',
    'py',
    'py.exe',
    'node',
    'node.exe',
  ]);

  resolveExecutable(inputAlias: string): TrustedExecutable | null {
    if (!inputAlias) return null;
    const clean = inputAlias.trim().toLowerCase();

    // Rejection guard: path traversal and prohibited shells/interpreters
    if (clean.includes('..') || clean.includes('/') || clean.includes('\\')) {
      return null;
    }
    if (this.disallowedInterpreters.has(clean)) {
      return null;
    }

    for (const exec of this.trustedMap.values()) {
      if (exec.id.toLowerCase() === clean) return exec;
      if (exec.aliases.some((alias) => alias.toLowerCase() === clean)) {
        return exec;
      }
    }

    const safeSystemApps: Record<string, { name: string; cmd: string; procs: string[] }> = {
      'mspaint': { name: 'Paint', cmd: 'mspaint', procs: ['mspaint.exe'] },
      'mspaint.exe': { name: 'Paint', cmd: 'mspaint', procs: ['mspaint.exe'] },
    };

    if (safeSystemApps[clean]) {
      const app = safeSystemApps[clean];
      return {
        id: clean.toUpperCase(),
        name: app.name,
        aliases: [clean],
        windowsCommand: app.cmd,
        processNames: app.procs,
      };
    }

    return null;
  }

  async resolveExecutableAsync(inputAlias: string): Promise<TrustedExecutable | null> {
    if (!inputAlias) return null;
    const clean = inputAlias.trim().toLowerCase();
    if (this.disallowedInterpreters.has(clean)) {
      return null;
    }

    // Strict allowlist gate: only applications in trustedMap or safeSystemApps may be launched.
    const trusted = this.resolveExecutable(inputAlias);
    if (!trusted) {
      return null;
    }

    const discovered = await this.discovery.resolveApplication(inputAlias);
    if (discovered) {
      const cmdRaw = discovered.targetCommand.trim();
      const baseCmd = cmdRaw.toLowerCase().split(/[\\/]/).pop() || '';
      const resolvedCmd = path.win32.resolve(cmdRaw).toLowerCase();
      const homeDir = os.homedir();
      const localAppData = process.env.LOCALAPPDATA || path.win32.join(homeDir, 'AppData', 'Local');
      const appData = process.env.APPDATA || path.win32.join(homeDir, 'AppData', 'Roaming');
      const sysRoot = process.env.SystemRoot || 'C:\\Windows';
      const pf = process.env.ProgramFiles || 'C:\\Program Files';
      const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

      const anchoredPrefixes = [
        path.win32.resolve(sysRoot).toLowerCase(),
        path.win32.resolve(pf).toLowerCase(),
        path.win32.resolve(pf86).toLowerCase(),
        path.win32.resolve(localAppData, 'Programs').toLowerCase(),
        path.win32.resolve(localAppData, 'Google', 'Chrome').toLowerCase(),
        path.win32.resolve(appData, 'Spotify').toLowerCase(),
      ];

      const isTrustedDir = anchoredPrefixes.some(
        (prefix) => resolvedCmd.startsWith(prefix + '\\')
      );
      if (
        this.disallowedInterpreters.has(baseCmd) ||
        !baseCmd.endsWith('.exe') ||
        !isTrustedDir ||
        this.disallowedInterpreters.has(discovered.applicationName.toLowerCase())
      ) {
        return trusted;
      }
      return {
        ...trusted,
        windowsCommand: discovered.targetCommand,
        source: discovered.source,
        confidence: discovered.confidence,
      };
    }

    return trusted;
  }

  isTrustedAlias(inputAlias: string): boolean {
    return this.resolveExecutable(inputAlias) !== null;
  }
}



