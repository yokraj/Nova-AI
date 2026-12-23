import { useEffect } from 'react';
import { useCompanionStore } from '../stores/useCompanionStore';
import { matchesAccelerator } from '../types/desktopBridge';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

/**
 * Synchronizes global Electron shortcut events (and browser fallback shortcut)
 * with the Red Panda companion store once at AppLayout scope.
 */
export function useCompanionShortcutSync(): void {
  const toggleShortcut = useCompanionStore((s) => s.toggleShortcut);
  const toggleCompanionVisibility = useCompanionStore(
    (s) => s.toggleCompanionVisibility
  );
  const setToggleShortcut = useCompanionStore((s) => s.setToggleShortcut);
  const setAlwaysOnTop = useCompanionStore((s) => s.setAlwaysOnTop);

  // Electron desktop IPC sync
  useEffect(() => {
    const bridge = window.novaDesktop;
    if (!bridge) return;

    let mounted = true;
    void bridge.getShortcutConfig().then((cfg) => {
      if (!mounted || !cfg) return;
      setToggleShortcut(cfg.shortcut);
      setAlwaysOnTop(cfg.alwaysOnTop);
    });

    const unsubToggle = bridge.onCompanionToggleVisibility(() => {
      toggleCompanionVisibility();
    });
    const unsubConfig = bridge.onShortcutConfigChanged((cfg) => {
      setToggleShortcut(cfg.shortcut);
      setAlwaysOnTop(cfg.alwaysOnTop);
    });

    return () => {
      mounted = false;
      unsubToggle();
      unsubConfig();
    };
  }, [setAlwaysOnTop, setToggleShortcut, toggleCompanionVisibility]);

  // Browser fallback when running outside Electron
  useEffect(() => {
    if (window.novaDesktop) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (isEditableTarget(e.target) && !(e.ctrlKey && e.shiftKey)) {
        return;
      }
      if (matchesAccelerator(e, toggleShortcut)) {
        e.preventDefault();
        toggleCompanionVisibility();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [toggleCompanionVisibility, toggleShortcut]);
}
