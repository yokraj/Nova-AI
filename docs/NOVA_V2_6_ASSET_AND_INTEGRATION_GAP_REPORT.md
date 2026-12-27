# Nova V2.6 — Asset & Integration Gap Report (Phase 0)

**Date:** 2026-12-23  
**Repository:** `C:\Projects\Nova-AI`

---

## 1. Existing Assets & 3D Stack Audit

| Item | Current State | Gap |
|---|---|---|
| **3D Model Assets (`*.glb`, `*.gltf`, `*.blend`, `*.fbx`)** | **None found** in `C:\Projects\Nova-AI`. Only `apps/frontend/src/assets/red-panda-core.jpg` (2D portrait) exists. | Need a full-body, rigged 3D Red Panda `.glb` with named anatomy meshes and 15 animation clips (`apps/frontend/public/models/red_panda.glb`). |
| **Blender Binary on Host** | Not installed (`blender` not on `PATH`; `C:\Program Files\Blender Foundation` absent). | Generate a valid glTF 2.0 binary (`.glb`) directly with a reproducible Python generator script (`scripts/assets/generate_red_panda_glb.py`) using stdlib `struct`/`json`/`math`, producing full hierarchical rigging, PBR materials, and 15 keyframed `AnimationClip`s. |
| **3D Rendering Packages** | `apps/frontend/package.json` has `react@19`, `framer-motion`, `zustand`, `lucide-react`, but **no** `three`, `@react-three/fiber`, or `@react-three/drei`. | Install `three`, `@types/three`, `@react-three/fiber`, `@react-three/drei`. |
| **Red Panda Component** | `RedPandaAssistant.tsx` currently renders `red-panda-core.jpg` with CSS 3D mouse-tilt. | Replace with lazy-loaded WebGL React Three Fiber `RedPanda3DCanvas.tsx` + WebGL/reduced-motion fallback. |

---

## 2. Existing Event Contracts Audit (Reusable)

| Source | Existing Contract / Hook | Mapped Companion State / Clip |
|---|---|---|
| **Voice Assistant** (`useNovaVoiceAssistant.ts`) | `voiceState`: `SLEEPING`, `LISTENING`, `TRANSCRIBING`, `THINKING`, `SPEAKING`, `INTERRUPTED`, `ERROR` | Wake -> `happy_jumping` -> `listening`; `LISTENING`/`TRANSCRIBING` -> `listening`; `SPEAKING` -> `speaking`; `INTERRUPTED` -> `return_to_idle` |
| **Conversation** (`useConversation.ts`) | `isStreaming`, `handleSendMessage`, `handleApproveAction`, `handleRejectAction` | `isStreaming` -> `thinking`; completion -> `celebration` -> `idle_breathing` |
| **Universal Command** (`useUniversalCommand.ts`) | `executionState`: `UNDERSTANDING`, `PLANNING`, `AWAITING_APPROVAL`, `EXECUTING`, `VERIFYING`, `COMPLETED`, `FAILED` | `UNDERSTANDING`/`PLANNING` -> `thinking`; `EXECUTING` -> `working_gestures` / `examining_researching`; `AWAITING_APPROVAL` -> `approval_gesture`; `COMPLETED` -> `celebration`; `FAILED` -> `concerned_error` |
| **WebSocket `/ws/dashboard`** (`schedule_notifications.py` + `SchedulePanel.tsx`) | `schedule_event` (`schedule.run_started`, `schedule.approval_required`, `schedule.auth_required`, `schedule.run_completed`, `schedule.run_failed`, `schedule.run_cancelled`) | Live background task & schedule events synchronized into one shared `useCompanionStore` with timestamp/stale-event protection |
| **App Shell & Routing** (`AppLayout.tsx`, `DashboardPage.tsx`) | `/` is Home/Chat; all other routes share `AppLayout` | Home renders large full-body companion; non-Home routes render persistent compact floating full-body companion |
