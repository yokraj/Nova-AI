# Nova AI — Phase C: Frontend Cleanup Audit (READ-ONLY)

**Date:** 2026-12-23  
**Repository:** `C:\Projects\Nova-AI`  
**Audit Mode:** Strictly Read-Only (0 files modified, moved, or deleted; 0 packages uninstalled)  
**Reference Search Scope:** `2,702` source, test, script, HTML, CSS, and config files across `apps/frontend/`, `apps/desktop/`, `scripts/`, `apps/backend/app/`, plus `pnpm-lock.yaml`  
**FINAL VERDICT:** **PASS**

---

## 1. Executive Summary

- Re-verified all **28** obsolete frontend UI/store/layout files plus the **3** unused mock engines (`31` files total, `221,205` bytes). Every single one of the `31` files has **0 references** outside the candidate set across all `2,702` scanned files (`ALL_ZERO_NON_CAND_HITS: True`).
- Re-verified `react-hook-form`, `react-markdown`, and `zod` in `apps/frontend/package.json`: **0** static, dynamic, or config imports across all `2,702` scanned files. All `3` are present in `pnpm-lock.yaml`, so removing them in a future cleanup requires `pnpm remove` (outside sandbox on Windows) to keep `pnpm-lock.yaml` synchronized.
- All protected integrations (Red Panda 3D companion, voice assistant, Electron desktop shell & shortcuts, current dashboard & navigation, browser automation, security, memory, scheduler, and active test scripts) remain intact and untouched.
- `tsc --noEmit` exited with code `0`; `runSkillTests.ts` ran with `10/11` unit tests passing and a pre-existing failure in `Test 6: Skill Search` + E2E smoke test (unrelated to any of the `31` candidates).

---

## 2. Candidate-by-Candidate Classification

### 2.1 Verified `SAFE_TO_REMOVE` Candidates (`31` Files, `221,205` Bytes)

Search scope for every entry below: static/dynamic imports, `React.lazy`, routes in `App.tsx`, `apps/frontend/scripts/*.ts`, `scripts/testing/*.ts`, `apps/desktop/src/**`, `apps/backend/app/**`, and `apps/frontend/*.{json,ts,html}`.

| Exact Path | Size (B) | Classification | Evidence & Reason |
|---|---:|---|---|
| `apps/frontend/src/features/nova-core/animations/novaCoreAnimations.ts` | 2,009 | **SAFE_TO_REMOVE** | `0` external references; legacy JARVIS/orb animation presets |
| `apps/frontend/src/features/nova-core/hooks/useNovaCommand.ts` | 3,106 | **SAFE_TO_REMOVE** | `0` external references; superseded by `features/conversation/` |
| `apps/frontend/src/features/nova-core/components/IntelligenceCapabilities.tsx` | 5,484 | **SAFE_TO_REMOVE** | `0` external references; superseded by `CapabilitiesPage.tsx` |
| `apps/frontend/src/features/nova-core/components/JarvisHolographicCore.tsx` | 677 | **SAFE_TO_REMOVE** | `0` external references; superseded by `RedPandaCompanionView.tsx` |
| `apps/frontend/src/features/nova-core/components/NovaCommandInput.tsx` | 4,875 | **SAFE_TO_REMOVE** | `0` external references; superseded by `DashboardPage.tsx` |
| `apps/frontend/src/features/nova-core/components/NovaContextPanel.tsx` | 4,518 | **SAFE_TO_REMOVE** | `0` external references; legacy nova-core UI |
| `apps/frontend/src/features/nova-core/components/NovaStatus.tsx` | 3,123 | **SAFE_TO_REMOVE** | `0` external references; legacy nova-core UI |
| `apps/frontend/src/features/nova-core/components/NovaVoiceControl.tsx` | 2,491 | **SAFE_TO_REMOVE** | `0` external references; active voice uses `VoicePage.tsx` / `useNovaVoiceAssistant.ts` |
| `apps/frontend/src/components/dashboard/ActivityTimelineWidget.tsx` | 8,545 | **SAFE_TO_REMOVE** | `0` external references; legacy dashboard widget |
| `apps/frontend/src/components/dashboard/DashboardAnalyticsWidget.tsx` | 10,748 | **SAFE_TO_REMOVE** | `0` external references; legacy dashboard widget |
| `apps/frontend/src/components/dashboard/JarvisBottomQuickActions.tsx` | 3,159 | **SAFE_TO_REMOVE** | `0` external references; legacy JARVIS cockpit widget |
| `apps/frontend/src/components/dashboard/JarvisRightContextPanels.tsx` | 12,019 | **SAFE_TO_REMOVE** | `0` external references; superseded by `RightPanel.tsx` |
| `apps/frontend/src/components/dashboard/NovaHeader.tsx` | 6,438 | **SAFE_TO_REMOVE** | `0` external references; superseded by `TopNavigation.tsx` |
| `apps/frontend/src/components/dashboard/NovaIntelligenceCore.tsx` | 27,075 | **SAFE_TO_REMOVE** | `0` external references; legacy orb core replaced by `RedPanda3DCanvas.tsx` |
| `apps/frontend/src/components/dashboard/QuickActionsWidget.tsx` | 7,867 | **SAFE_TO_REMOVE** | `0` external references; legacy dashboard widget |
| `apps/frontend/src/components/dashboard/UniversalCommandArea.tsx` | 48,026 | **SAFE_TO_REMOVE** | `0` external references; superseded by `DashboardPage.tsx` |
| `apps/frontend/src/features/dashboard/components/ActiveWorkCenter.tsx` | 8,172 | **SAFE_TO_REMOVE** | `0` external references; legacy dashboard widget |
| `apps/frontend/src/features/dashboard/components/NovaCommandSurface.tsx` | 11,847 | **SAFE_TO_REMOVE** | `0` external references; legacy dashboard widget |
| `apps/frontend/src/features/universal-command/components/JarvisFloatingCommandBar.tsx` | 27,245 | **SAFE_TO_REMOVE** | `0` external references; legacy JARVIS floating bar |
| `apps/frontend/src/layouts/NavigationItem.tsx` | 2,899 | **SAFE_TO_REMOVE** | `0` external references; `Sidebar.tsx` renders nav items directly |
| `apps/frontend/src/layouts/SidebarSection.tsx` | 1,181 | **SAFE_TO_REMOVE** | `0` external references; unused layout helper |
| `apps/frontend/src/layouts/StatusBar.tsx` | 2,424 | **SAFE_TO_REMOVE** | `0` external references; unused layout footer |
| `apps/frontend/src/components/RuntimeDiagnosticsDrawer.tsx` | 4,145 | **SAFE_TO_REMOVE** | `0` external references; unused diagnostics drawer |
| `apps/frontend/src/stores/useAgentStore.ts` | 344 | **SAFE_TO_REMOVE** | `0` external references; superseded legacy store |
| `apps/frontend/src/stores/useChatStore.ts` | 713 | **SAFE_TO_REMOVE** | `0` external references; superseded legacy store |
| `apps/frontend/src/stores/useDashboardStore.ts` | 445 | **SAFE_TO_REMOVE** | `0` external references; superseded legacy store |
| `apps/frontend/src/stores/useMemoryStore.ts` | 550 | **SAFE_TO_REMOVE** | `0` external references; superseded legacy store |
| `apps/frontend/src/stores/useThemeStore.ts` | 376 | **SAFE_TO_REMOVE** | `0` external references; superseded legacy store |
| `apps/frontend/src/features/voice/mock/mockVoiceEngine.ts` | 2,388 | **SAFE_TO_REMOVE** | `0` external references; unused voice mock |
| `apps/frontend/src/features/conversation/mock/mockConversationEngine.ts` | 6,770 | **SAFE_TO_REMOVE** | `0` external references; unused conversation mock |
| `apps/frontend/src/features/browser/mock/mockBrowserEngine.ts` | 1,546 | **SAFE_TO_REMOVE** | `0` external references; unused browser mock |

### 2.2 `KEEP` / `INVESTIGATE` Items (Excluded from Removal)

- **KEEP (Verified Active / Test-Harness Dependencies):**
  - `apps/frontend/src/features/universal-command/mock/mockExecutionEngine.ts` (imported by `apps/frontend/scripts/runRealCommandExecutionTests.ts`)
  - `apps/frontend/src/features/skills/tests/skillEngine.test.ts` (imported by `apps/frontend/scripts/runSkillTests.ts`)
  - `apps/frontend/src/features/browser/tests/browserRuntime.test.ts` (imported by `apps/frontend/scripts/runBrowserTests.ts`)
  - `apps/frontend/src/features/native-bridge/tests/approvalTokenVerification.test.ts` (security verification test)
  - `apps/frontend/src/assets/nova-core.png` (imported by `VoiceOrb.tsx`, `useNovaVoiceAssistant.ts`, `mockMemoryData.ts`, `mockKnowledgeData.ts`)
- **INVESTIGATE (Not Recommended for Removal Without Owner Confirmation):**
  - `apps/frontend/src/features/vision/components/VisionTargetPreview.tsx`
  - `apps/frontend/src/features/device-control/components/SystemExecutionCard.tsx`
  - `apps/frontend/src/features/browser/hooks/useBrowserControl.ts`
  - `apps/frontend/src/features/browser/resolvers/pageTargetResolver.ts`
  - `apps/frontend/src/features/browser/types/browserError.ts`

---

## 3. Dependency Usage Analysis (`apps/frontend/package.json` & `pnpm-lock.yaml`)

| Package | Version in `package.json` | Code Hits (`2,702` files) | In `pnpm-lock.yaml` | Classification |
|---|---|---:|---|---|
| `react-hook-form` | `^7.54.2` | `0` | Yes | **SAFE_TO_REMOVE** (via `pnpm remove`) |
| `react-markdown` | `^9.0.3` | `0` | Yes | **SAFE_TO_REMOVE** (via `pnpm remove`) |
| `zod` | `^3.24.1` | `0` | Yes | **SAFE_TO_REMOVE** (via `pnpm remove`) |
| `@types/three` | `^0.188.0` | Ambient TS types for `three` | Yes | **KEEP** |

---

## 4. Protected Integration Verification

Confirmed present and untouched (`ALL_PROTECTED_EXIST: True`):
- **Red Panda Companion:** `RedPandaCompanionView.tsx`, `RedPanda3DCanvas.tsx`, `useCompanionStore.ts`, `apps/frontend/public/models/red_panda.glb`, `apps/frontend/src/assets/red-panda-core.jpg`.
- **Voice Assistant:** `VoiceOrb.tsx`, `useNovaVoiceAssistant.ts`, `VoicePage.tsx`.
- **Electron & Shortcuts:** `apps/desktop/src/{main,preload,shortcutManager}.ts`, `useCompanionShortcutSync.ts`, `KeyboardShortcutsSection.tsx`, `SettingsPage.tsx`.
- **Dashboard & Navigation:** `AppLayout.tsx`, `DashboardPage.tsx`, `Sidebar.tsx`, `TopNavigation.tsx`.

---

## 5. TypeScript & Frontend Test Results

- **TypeScript (`node ./node_modules/typescript/bin/tsc --noEmit` in `apps/frontend`):** **PASS** (`TSC_EXIT:0`, `0` errors).
- **Skill Engine Test Suite (`node ./node_modules/tsx/dist/cli.mjs scripts/runSkillTests.ts`):** **Exited with code `1` (pre-existing failure unrelated to cleanup candidates)**:
  - `10/11` unit tests passed (`Test 1`–`5`, `7`–`11`).
  - `Test 6: Skill Search` failed (`Skill with ID skill-1798033810667-7by7t not found.`), and the real E2E smoke test reported `Success: false, Executed Steps: 0`.

---

## 6. Unresolved Uncertainties

- The `5` files marked **INVESTIGATE** (`VisionTargetPreview.tsx`, `SystemExecutionCard.tsx`, `useBrowserControl.ts`, `pageTargetResolver.ts`, `browserError.ts`) have no current imports in `src/` or `scripts/`, but may be intended for upcoming vision/browser/device UI cards; they are excluded from the removal manifest.
- `runSkillTests.ts` Test 6 and E2E skill execution currently fail in the uncleaned repo and are unrelated to the `31` legacy files.

---

## 7. Recommended Removal Manifest (Separated — Not Executed)

1. **Delete `31` legacy/obsolete files (`221,205` B):**
   - `apps/frontend/src/features/nova-core/**` (`8` files listed in Section 2.1)
   - `apps/frontend/src/components/dashboard/{ActivityTimelineWidget,DashboardAnalyticsWidget,JarvisBottomQuickActions,JarvisRightContextPanels,NovaHeader,NovaIntelligenceCore,QuickActionsWidget,UniversalCommandArea}.tsx`
   - `apps/frontend/src/features/dashboard/components/{ActiveWorkCenter,NovaCommandSurface}.tsx`
   - `apps/frontend/src/features/universal-command/components/JarvisFloatingCommandBar.tsx`
   - `apps/frontend/src/layouts/{NavigationItem,SidebarSection,StatusBar}.tsx`
   - `apps/frontend/src/components/RuntimeDiagnosticsDrawer.tsx`
   - `apps/frontend/src/stores/use{Agent,Chat,Dashboard,Memory,Theme}Store.ts`
   - `apps/frontend/src/features/{voice/mock/mockVoiceEngine,conversation/mock/mockConversationEngine,browser/mock/mockBrowserEngine}.ts`
2. **Remove `3` unused dependencies (`pnpm --filter @nova-ai/frontend remove react-hook-form react-markdown zod`):**
   - Updates `apps/frontend/package.json` and `pnpm-lock.yaml` cleanly.
3. **Post-Cleanup Verification Gate:**
   - Re-run `tsc --noEmit`, `eslint`, and `vite build` (`tsc -b && vite build`).
