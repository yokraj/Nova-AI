import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Keyboard, RotateCcw } from 'lucide-react';
import { useCompanionStore } from '@/features/companion/stores/useCompanionStore';
import {
  DEFAULT_COMPANION_SHORTCUT,
  detectClientShortcutConflict,
  formatAcceleratorForDisplay,
  keyboardEventToAccelerator,
} from '@/features/companion/types/desktopBridge';

export const KeyboardShortcutsSection: React.FC = () => {
  const {
    toggleShortcut,
    alwaysOnTop,
    setToggleShortcut,
    setAlwaysOnTop,
  } = useCompanionStore();

  const [recording, setRecording] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const applyShortcut = useCallback(
    async (accelerator: string) => {
      setErrorMsg(null);
      setStatusMsg(null);

      const clientConflict = detectClientShortcutConflict(accelerator);
      if (clientConflict) {
        setErrorMsg(clientConflict);
        return;
      }

      if (window.novaDesktop) {
        const res = await window.novaDesktop.setShortcut(accelerator);
        if (!res.ok) {
          setErrorMsg(res.conflict || res.error || 'Failed to register shortcut.');
          return;
        }
        setToggleShortcut(res.shortcut || accelerator);
        setStatusMsg(
          `Registered global shortcut: ${formatAcceleratorForDisplay(res.shortcut || accelerator)}`
        );
        return;
      }

      setToggleShortcut(accelerator);
      setStatusMsg(`Saved shortcut: ${formatAcceleratorForDisplay(accelerator)}`);
    },
    [setToggleShortcut]
  );

  useEffect(() => {
    if (!recording) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Escape') {
        setRecording(false);
        return;
      }

      const acc = keyboardEventToAccelerator(e);
      if (!acc) {
        setErrorMsg('Press a modifier (Ctrl, Alt, or Shift) together with a key.');
        return;
      }

      setRecording(false);
      void applyShortcut(acc);
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [applyShortcut, recording]);

  const handleRestoreDefault = async () => {
    setRecording(false);
    setErrorMsg(null);
    setStatusMsg(null);

    if (window.novaDesktop) {
      const res = await window.novaDesktop.resetShortcut();
      if (!res.ok) {
        setErrorMsg(res.conflict || res.error || 'Failed to restore default shortcut.');
        return;
      }
      setToggleShortcut(res.shortcut || DEFAULT_COMPANION_SHORTCUT);
      setStatusMsg(`Restored default shortcut: ${formatAcceleratorForDisplay(DEFAULT_COMPANION_SHORTCUT)}`);
      return;
    }

    setToggleShortcut(DEFAULT_COMPANION_SHORTCUT);
    setStatusMsg(`Restored default shortcut: ${formatAcceleratorForDisplay(DEFAULT_COMPANION_SHORTCUT)}`);
  };

  const handleAlwaysOnTopChange = async (checked: boolean) => {
    setErrorMsg(null);
    if (window.novaDesktop) {
      const res = await window.novaDesktop.setAlwaysOnTop(checked);
      if (!res.ok) {
        setErrorMsg(res.error || 'Failed to update always-on-top mode.');
        return;
      }
    }
    setAlwaysOnTop(checked);
  };

  return (
    <section
      aria-label="Keyboard Shortcuts"
      className="rounded-2xl bg-[#12141c]/90 border border-white/[0.08] p-6 space-y-5"
    >
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center space-x-3">
          <div className="p-2.5 rounded-xl bg-orange-500/15 border border-orange-500/30 text-orange-300">
            <Keyboard className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-slate-100">Keyboard Shortcuts</h2>
            <p className="text-xs text-slate-400">
              Global hotkey to show, restore, or hide Nova&apos;s 3D Red Panda companion
            </p>
          </div>
        </div>
      </div>

      <div className="rounded-xl bg-white/[0.03] border border-white/[0.07] p-4 flex items-center justify-between gap-4 flex-wrap">
        <div>
          <div className="text-sm font-medium text-slate-200">Toggle Red Panda Companion</div>
          <div className="text-xs text-slate-400 mt-0.5">
            Works globally when running in Nova Desktop; restores minimized companion and preserves state.
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <kbd className="px-3 py-1.5 rounded-lg bg-[#0b0c10] border border-white/[0.14] text-xs font-mono text-orange-200">
            {recording ? 'Press key combination… (Esc to cancel)' : formatAcceleratorForDisplay(toggleShortcut)}
          </kbd>

          <button
            type="button"
            onClick={() => {
              setErrorMsg(null);
              setStatusMsg(null);
              setRecording((prev) => !prev);
            }}
            className="px-3 py-1.5 rounded-lg bg-orange-500/20 hover:bg-orange-500/30 border border-orange-400/40 text-xs font-medium text-orange-200 transition-colors cursor-pointer"
          >
            {recording ? 'Cancel' : 'Customize'}
          </button>

          <button
            type="button"
            onClick={() => void handleRestoreDefault()}
            disabled={toggleShortcut === DEFAULT_COMPANION_SHORTCUT && !recording}
            className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] disabled:opacity-40 border border-white/[0.1] text-xs text-slate-300 transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Restore Default</span>
          </button>
        </div>
      </div>

      <div className="rounded-xl bg-white/[0.03] border border-white/[0.07] p-4 flex items-center justify-between gap-4">
        <div>
          <div className="text-sm font-medium text-slate-200">Always on Top (Floating Companion Window)</div>
          <div className="text-xs text-slate-400 mt-0.5">
            Keep the Nova Desktop window above other applications when summoned with the shortcut.
          </div>
        </div>
        <label className="inline-flex items-center cursor-pointer">
          <input
            type="checkbox"
            checked={alwaysOnTop}
            onChange={(e) => void handleAlwaysOnTopChange(e.target.checked)}
            className="sr-only peer"
            aria-label="Always on top floating window"
          />
          <div className="w-10 h-5 bg-white/10 rounded-full peer peer-checked:bg-orange-500 relative transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:bg-white after:rounded-full after:transition-transform peer-checked:after:translate-x-5" />
        </label>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="flex items-center space-x-2 px-3.5 py-2.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs text-rose-200"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusMsg && !errorMsg && (
        <div
          role="status"
          className="flex items-center space-x-2 px-3.5 py-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-xs text-emerald-200"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}
    </section>
  );
};
