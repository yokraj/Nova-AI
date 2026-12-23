import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CompanionShortcutManager,
  DEFAULT_COMPANION_SHORTCUT,
  detectShortcutConflict,
  GlobalShortcutLike,
  normalizeAccelerator,
} from './shortcutManager';

function createFakeGlobalShortcut(busy: Set<string> = new Set()): {
  api: GlobalShortcutLike;
  registered: Map<string, () => void>;
  unregisteredAllCount: number;
  getUnregisterAllCount: () => number;
} {
  const registered = new Map<string, () => void>();
  let unregisteredAllCount = 0;
  return {
    api: {
      register(acc, cb) {
        if (busy.has(acc) || registered.has(acc)) return false;
        registered.set(acc, cb);
        return true;
      },
      unregister(acc) {
        registered.delete(acc);
      },
      unregisterAll() {
        registered.clear();
        unregisteredAllCount += 1;
      },
      isRegistered(acc) {
        return registered.has(acc);
      },
    },
    registered,
    unregisteredAllCount,
    getUnregisterAllCount: () => unregisteredAllCount,
  };
}

test('normalizeAccelerator and conflict detection', () => {
  assert.equal(normalizeAccelerator('ctrl+shift+space'), 'CommandOrControl+Shift+Space');
  assert.equal(normalizeAccelerator('Space'), null);
  assert.ok(detectShortcutConflict('Ctrl+C')?.includes('Copy'));
  assert.ok(detectShortcutConflict('Ctrl+W')?.includes('Close'));
  assert.equal(detectShortcutConflict('Ctrl+Shift+Space'), null);
});

test('default registration, custom shortcut persistence across restart, and restore default', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-shortcut-test-'));
  const cfgPath = path.join(tmpDir, 'companion-shortcuts.json');
  const fake = createFakeGlobalShortcut();
  let triggered = 0;

  const mgr1 = new CompanionShortcutManager(fake.api, cfgPath, () => {
    triggered += 1;
  });
  mgr1.loadConfig();
  const initRes = mgr1.registerCurrent();
  assert.equal(initRes.ok, true);
  assert.equal(initRes.shortcut, DEFAULT_COMPANION_SHORTCUT);
  assert.equal(fake.registered.has(DEFAULT_COMPANION_SHORTCUT), true);

  // Simulate trigger
  fake.registered.get(DEFAULT_COMPANION_SHORTCUT)?.();
  assert.equal(triggered, 1);

  // Change to custom shortcut + alwaysOnTop
  const setRes = mgr1.setShortcut('Ctrl+Alt+P');
  assert.equal(setRes.ok, true);
  assert.equal(setRes.shortcut, 'CommandOrControl+Alt+P');
  assert.equal(fake.registered.has(DEFAULT_COMPANION_SHORTCUT), false);
  assert.equal(fake.registered.has('CommandOrControl+Alt+P'), true);
  mgr1.setAlwaysOnTop(true);
  mgr1.dispose();
  assert.equal(fake.getUnregisterAllCount(), 1);

  // Simulate restart with fresh manager reading persisted config
  const fake2 = createFakeGlobalShortcut();
  const mgr2 = new CompanionShortcutManager(fake2.api, cfgPath, () => {});
  const loaded = mgr2.loadConfig();
  assert.equal(loaded.shortcut, 'CommandOrControl+Alt+P');
  assert.equal(loaded.alwaysOnTop, true);
  assert.equal(mgr2.registerCurrent().ok, true);
  assert.equal(fake2.registered.has('CommandOrControl+Alt+P'), true);

  // Restore default
  const resetRes = mgr2.resetToDefault();
  assert.equal(resetRes.ok, true);
  assert.equal(resetRes.shortcut, DEFAULT_COMPANION_SHORTCUT);
  assert.equal(fake2.registered.has(DEFAULT_COMPANION_SHORTCUT), true);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('rolls back cleanly if OS rejects shortcut registration', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-shortcut-busy-'));
  const cfgPath = path.join(tmpDir, 'companion-shortcuts.json');
  const fake = createFakeGlobalShortcut(new Set(['CommandOrControl+Shift+K']));
  const mgr = new CompanionShortcutManager(fake.api, cfgPath, () => {});
  mgr.registerCurrent();

  const res = mgr.setShortcut('Ctrl+Shift+K');
  assert.equal(res.ok, false);
  assert.ok(res.conflict);
  assert.equal(mgr.getConfig().shortcut, DEFAULT_COMPANION_SHORTCUT);
  assert.equal(fake.registered.has(DEFAULT_COMPANION_SHORTCUT), true);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
