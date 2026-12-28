# Nova AI — Red Panda Animated Desktop Companion Implementation Report

**Date:** 2026-12-28  
**Repository:** `C:\Projects\Nova-AI`  
**Git operations:** None (per request)  
**Final Verdict:** **PARTIAL** *(real transparent, frameless, always-on-top, draggable, click-through 3D rigged Red Panda companion window verified live in production Electron 35.7.5 reacting to real Swarm execution `idle` → `celebration`; `sleeping` reuses `idle_breathing` clip and live microphone/wake-word events were not tested)*

---

## 1. Existing Assets & Infrastructure Audited

- **3D rigged asset:** `apps/frontend/public/models/red_panda.glb` (`863,736` bytes, **15 animation clips**: `idle_breathing`, `blinking`, `tail_movement`, `listening`, `head_tilting`, `thinking`, `speaking`, `walking`, `examining_researching`, `working_gestures`, `approval_gesture`, `happy_jumping`, `celebration`, `concerned_error`, `return_to_idle`).
- **2D avatar asset:** `apps/frontend/src/assets/red-panda-core.jpg` (`705,178` bytes).
- **Bug fixed during audit:** `RedPanda3DCanvas.tsx:18` used root-relative `MODEL_URL = '/models/red_panda.glb'`, which fails on Electron `file://`. Changed to `./models/red_panda.glb`.
- **Reusable store & canvas:** `useCompanionStore.ts`, `RedPanda3DCanvas.tsx`, `useCompanionEventSync.ts`, `useCompanionShortcutSync.ts`.

---

## 2. Files Created / Modified

1. `apps/frontend/src/features/companion/components/RedPanda3DCanvas.tsx`
   - Fixed `MODEL_URL` from `'/models/red_panda.glb'` to `'./models/red_panda.glb'` for Electron `file://` compatibility.
2. `apps/frontend/src/features/companion/stores/useCompanionStore.ts`
   - Added `'sleeping'` to `CompanionActivityState`, `STATE_PRIORITY` (`5`), and `ACTIVITY_TO_CLIP` (`'idle_breathing'`).
3. `apps/frontend/src/pages/CompanionPetPage.tsx` *(new)*
   - Minimal standalone transparent route (`#/companion`) rendering only the rigged 3D Red Panda (zero dashboard chrome or opaque background).
   - Click-through outside the character (`setCompanionIgnoreMouse(true)` by default, toggled to `false` on character hover).
   - Draggable via `-webkit-app-region: drag`.
   - Double-click toggles `sleeping` / `wake`.
4. `apps/frontend/src/routes/AppRoutes.tsx`
   - Mounted `/companion` outside `AppLayout`.
5. `apps/desktop/src/main.ts`, `apps/desktop/src/preload.ts`, `apps/frontend/src/features/companion/types/desktopBridge.ts`
   - Added frameless, transparent, always-on-top `companionWindow` (`260×260`, `transparent: true`, `frame: false`, `skipTaskbar: true`, `backgroundColor: '#00000000'`, `setIgnoreMouseEvents(true, { forward: true })`).
   - Exposed narrow IPC methods: `toggleCompanionPetWindow()`, `setCompanionIgnoreMouse(ignore)`, `onCompanionStateUpdate(callback)` (strict sender validation; zero secrets exposed).
   - Event-driven Swarm state broadcasting: `PLANNING` → `thinking`, `RUNNING` → `working`, `AWAITING_APPROVAL` → `approval_required`, `COMPLETED` → `celebration`, `FAILED` → `error`, `CANCELLED` → `idle`.
   - Clean teardown in `app.on('will-quit')`.

---

## 3. State Mapping (All 9 Requested States)

| State | Clip in `red_panda.glb` | Real Trigger |
| --- | --- | --- |
| `IDLE` | `idle_breathing` (+ `blinking`, `tail_movement`) | No active task / Swarm cancelled |
| `WAKE` | `happy_jumping` | Wake-word / user double-click from sleep |
| `LISTENING` | `listening` | Microphone active |
| `THINKING` | `thinking` | LLM / Swarm planning |
| `SPEAKING` | `speaking` | TTS playback |
| `WORKING` | `working_gestures` | Swarm task execution |
| `SUCCESS` | `celebration` | Swarm verified `COMPLETED` |
| `ERROR` | `concerned_error` | Swarm execution `FAILED` |
| `SLEEPING` | `idle_breathing` *(no dedicated sleep clip)* | Explicit double-click / sleep event |

---

## 4. Build & Test Verification — **PASS**

- **Desktop build & Swarm bundle:** `tsc.cmd -p tsconfig.json && node scripts/bundle-swarm.cjs` → `dist\swarmRuntime.cjs` (`285.6kb`, `190ms`) — **PASS**
- **Desktop unit tests:** **`21 passed, 0 failed`** (`345.73 ms`) — **PASS**
- **Frontend TypeScript:** `tsc.cmd --noEmit` — **PASS** (exit code `0`)
- **Frontend Vite build:** `vite.cmd build` — **PASS** (`✓ built in 16.53s`, `CompanionPetPage` `1.69 kB`)

### Live Production Electron Companion Window Verification (CDP `127.0.0.1:9222`) — **PASS**

```json
TOGGLE_PET_OPEN: {"ok":true,"visible":true}
TARGETS_COUNT: 2
PET_INFO: {
  "url": "file:///C:/Projects/Nova-AI/apps/frontend/dist/index.html#/companion",
  "state": "idle",
  "htmlBg": "rgba(0, 0, 0, 0)",
  "bodyBg": "rgba(0, 0, 0, 0)",
  "hasCanvas": true
}
SCREENSHOT: v_companion_pet_live.png
PET_STATE_AFTER_SWARM: celebration
TOGGLE_PET_HIDE: {"ok":true,"visible":false}
```

---

## 5. Known Limitations & Missing Assets

1. **No dedicated `sleeping` animation clip** inside `red_panda.glb` (currently reuses `idle_breathing`).
2. **Model visual fidelity:** `red_panda.glb` renders cleanly on a transparent background, but its geometry is stylized/low-poly rather than photorealistic fur. A higher-fidelity rigged GLB (with a dedicated `sleeping` clip and improved head/neck seam geometry) is recommended for future polish.
3. **Live microphone/wake-word/TTS events** were not triggered in the headless CDP test run (covered by existing `useCompanionEventSync` mappings).
4. No Git operations performed.
