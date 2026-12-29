import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface DiscoveredWindowsApp {
  id: string;
  name: string;
  executablePath?: string;
  publisher?: string;
  source: 'HKLM_UNINSTALL' | 'HKLM_WOW64_UNINSTALL' | 'HKCU_UNINSTALL' | 'WINDOWS_SYSTEM';
  isSystem?: boolean;
}

export interface WindowsAppDiscoveryResult {
  items: DiscoveredWindowsApp[];
  partial: boolean;
  failedHives: string[];
  completedHives: string[];
}

export const REGISTRY_HIVES: Array<{
  key: string;
  source: DiscoveredWindowsApp['source'];
}> = [
  { key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall', source: 'HKLM_UNINSTALL' },
  { key: 'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall', source: 'HKLM_WOW64_UNINSTALL' },
  { key: 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall', source: 'HKCU_UNINSTALL' },
];

export const REG_TIMEOUT_MS = 12_000;
const REG_MAX_BUFFER = 8 * 1024 * 1024;
const MAX_APPS = 250;
const COMPLETE_CACHE_TTL_MS = 60_000;
const PARTIAL_CACHE_TTL_MS = 10_000;

let cachedDiscovery: { at: number; result: WindowsAppDiscoveryResult } | null = null;
let inFlightDiscovery: Promise<WindowsAppDiscoveryResult> | null = null;

function sanitizeAppId(name: string, source: string): string {
  const slug = `${source}_${name}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return slug || 'app_unknown';
}

function normalizeExeCandidate(raw: string): string | undefined {
  if (!raw) return undefined;
  let cleaned = raw.trim();
  cleaned = cleaned.replace(/,\s*-?\d+\s*$/, '').trim();
  if (cleaned.startsWith('"') && cleaned.endsWith('"')) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  const exeIdx = cleaned.toLowerCase().indexOf('.exe');
  if (exeIdx === -1) return undefined;
  const candidate = cleaned.slice(0, exeIdx + 4).trim();
  if (!candidate || candidate.includes('..') || !path.isAbsolute(candidate)) return undefined;
  const base = path.basename(candidate).toLowerCase();
  if (base.startsWith('unins') || base.includes('uninstall') || base === 'msiexec.exe') return undefined;
  try {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function parseRegQueryOutput(output: string, source: DiscoveredWindowsApp['source']): DiscoveredWindowsApp[] {
  const results: DiscoveredWindowsApp[] = [];
  const blocks = output.split(/\r?\n\r?\n/);

  for (const block of blocks) {
    if (!block.trim()) continue;
    let displayName = '';
    let publisher = '';
    let displayIcon = '';
    let installLocation = '';
    let systemComponent = false;

    for (const line of block.split(/\r?\n/)) {
      const m = line.match(/^\s{4}(\S+)\s+REG_(?:SZ|EXPAND_SZ|DWORD)\s+(.+)$/);
      if (!m) continue;
      const valName = m[1].toLowerCase();
      const valData = m[2].trim();
      if (valName === 'displayname') displayName = valData;
      else if (valName === 'publisher') publisher = valData;
      else if (valName === 'displayicon') displayIcon = valData;
      else if (valName === 'installlocation') installLocation = valData;
      else if (valName === 'systemcomponent' && (valData === '0x1' || valData === '1')) {
        systemComponent = true;
      }
    }

    if (!displayName || systemComponent) continue;
    if (displayName.length < 2 || displayName.length > 120) continue;

    let executablePath = normalizeExeCandidate(displayIcon);
    if (!executablePath && installLocation && path.isAbsolute(installLocation)) {
      const safeBase = displayName.toLowerCase().replace(/[^a-z0-9]/g, '');
      try {
        if (fs.existsSync(installLocation) && fs.statSync(installLocation).isDirectory()) {
          const entries = fs.readdirSync(installLocation).slice(0, 40);
          const exe = entries.find((f) => {
            const lower = f.toLowerCase();
            return (
              lower.endsWith('.exe') &&
              !lower.includes('unins') &&
              !lower.includes('update') &&
              safeBase.length >= 3 &&
              lower.replace(/[^a-z0-9]/g, '').includes(safeBase.slice(0, 4))
            );
          });
          if (exe) {
            executablePath = path.join(installLocation, exe);
          }
        }
      } catch {
        // Ignore inaccessible install directories
      }
    }

    results.push({
      id: sanitizeAppId(displayName, source),
      name: displayName,
      executablePath,
      publisher: publisher || undefined,
      source,
    });
  }
  return results;
}

interface HiveQueryOutcome {
  source: DiscoveredWindowsApp['source'];
  items: DiscoveredWindowsApp[];
  ok: boolean;
}

function queryHive(hiveKey: string, source: DiscoveredWindowsApp['source']): Promise<HiveQueryOutcome> {
  return new Promise((resolve) => {
    execFile(
      'reg.exe',
      ['query', hiveKey, '/s'],
      {
        shell: false,
        windowsHide: true,
        timeout: REG_TIMEOUT_MS,
        maxBuffer: REG_MAX_BUFFER,
      },
      (err, stdout) => {
        const out = String(stdout || '');
        if (err && !out) {
          resolve({ source, items: [], ok: false });
          return;
        }
        resolve({
          source,
          items: parseRegQueryOutput(out, source),
          // Preserve partial stdout items while still flagging a failed/timed-out hive
          ok: !err,
        });
      }
    );
  });
}

function getVerifiedWindowsBuiltins(): DiscoveredWindowsApp[] {
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const candidates: Array<{ id: string; name: string; rel: string; publisher: string }> = [
    { id: 'windows_system_notepad', name: 'Notepad', rel: 'System32\\notepad.exe', publisher: 'Microsoft Corporation' },
    { id: 'windows_system_calculator', name: 'Calculator', rel: 'System32\\calc.exe', publisher: 'Microsoft Corporation' },
    { id: 'windows_system_mspaint', name: 'Paint', rel: 'System32\\mspaint.exe', publisher: 'Microsoft Corporation' },
    { id: 'windows_system_explorer', name: 'File Explorer', rel: 'explorer.exe', publisher: 'Microsoft Corporation' },
  ];
  const found: DiscoveredWindowsApp[] = [];
  for (const c of candidates) {
    const full = path.join(sysRoot, c.rel);
    try {
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        found.push({
          id: c.id,
          name: c.name,
          executablePath: full,
          publisher: c.publisher,
          source: 'WINDOWS_SYSTEM',
          isSystem: true,
        });
      }
    } catch {
      // Skip inaccessible entries
    }
  }
  return found;
}

export function clearWindowsAppDiscoveryCache(): void {
  cachedDiscovery = null;
}

export async function discoverInstalledWindowsApps(
  forceRefresh = false,
  hiveQueryFn: (key: string, source: DiscoveredWindowsApp['source']) => Promise<HiveQueryOutcome> = queryHive
): Promise<WindowsAppDiscoveryResult> {
  const usingDefaultQuery = hiveQueryFn === queryHive;
  if (usingDefaultQuery && !forceRefresh && cachedDiscovery) {
    const ttl = cachedDiscovery.result.partial ? PARTIAL_CACHE_TTL_MS : COMPLETE_CACHE_TTL_MS;
    if (Date.now() - cachedDiscovery.at < ttl) {
      return cachedDiscovery.result;
    }
  }

  if (usingDefaultQuery && !forceRefresh && inFlightDiscovery) {
    return inFlightDiscovery;
  }

  const run = async (): Promise<WindowsAppDiscoveryResult> => {
    const outcomes = await Promise.all(
      REGISTRY_HIVES.map((h) => hiveQueryFn(h.key, h.source))
    );
    const failedHives: string[] = [];
    const completedHives: string[] = [];
    const combined: DiscoveredWindowsApp[] = [...getVerifiedWindowsBuiltins()];

    for (const outcome of outcomes) {
      if (outcome.ok) {
        completedHives.push(outcome.source);
      } else {
        failedHives.push(outcome.source);
      }
      if (Array.isArray(outcome.items) && outcome.items.length > 0) {
        combined.push(...outcome.items);
      }
    }

    const seenNames = new Set<string>();
    const seenPaths = new Set<string>();
    const deduped: DiscoveredWindowsApp[] = [];

    for (const app of combined) {
      const nameKey = app.name.trim().toLowerCase();
      const pathKey = app.executablePath ? app.executablePath.toLowerCase() : '';
      if (seenNames.has(nameKey)) continue;
      if (pathKey && seenPaths.has(pathKey)) continue;
      seenNames.add(nameKey);
      if (pathKey) seenPaths.add(pathKey);
      deduped.push(app);
      if (deduped.length >= MAX_APPS) break;
    }

    deduped.sort((a, b) => a.name.localeCompare(b.name));
    const result: WindowsAppDiscoveryResult = {
      items: deduped,
      partial: failedHives.length > 0,
      failedHives,
      completedHives,
    };

    if (usingDefaultQuery) {
      cachedDiscovery = { at: Date.now(), result };
    }
    return result;
  };

  if (!usingDefaultQuery) {
    return run();
  }

  inFlightDiscovery = run().finally(() => {
    inFlightDiscovery = null;
  });
  return inFlightDiscovery;
}
