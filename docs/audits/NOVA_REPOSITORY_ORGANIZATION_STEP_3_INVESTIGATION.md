# Nova AI — Step 3: Swarm Workspace Migration Investigation

**Date:** 2026-12-23  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only (no files moved or modified)  
**FINAL VERDICT:** **SAFE_WITH_REFERENCE_UPDATES**

---

## 1. File Inventory

- **Source Directory:** `apps/frontend/.nova_swarm_workspace/` (`EXISTS: True`)
- **Proposed Destination:** `data/swarm_workspace/` (`DEST_EXISTS: False`)
- **Contents:** `1` file, `61` bytes total:
  - `apps/frontend/.nova_swarm_workspace/README.txt` (`61` bytes) — runtime-generated test/initialization artifact containing `"Nova AI Multi-Agent Swarm Workspace Initialized Successfully."`.
- **Source or Config Files Inside:** `0`.

---

## 2. Dependency & Reference Findings

Repository-wide search across `apps/`, `scripts/`, and `.agents/` found **exactly 1 file** referencing `.nova_swarm_workspace`:

- `apps/frontend/src/features/swarm/planner/swarmTaskDecomposer.ts`:
  - **Line 61:** `toolArguments: { path: 'c:\\Projects\\Nova-AI\\apps\\frontend\\.nova_swarm_workspace' }` (`filesystem.create_directory`)
  - **Line 78:** `path: 'c:\\Projects\\Nova-AI\\apps\\frontend\\.nova_swarm_workspace\\README.txt'` (`filesystem.write_file`)
  - **Line 114:** `toolArguments: { path: 'c:\\Projects\\Nova-AI\\apps\\frontend\\.nova_swarm_workspace\\README.txt' }` (`filesystem.read_file`)

Callers / Importers of `SwarmTaskDecomposer`:
- `apps/frontend/src/features/swarm/runtime/swarmOrchestrator.ts` (imports `SwarmTaskDecomposer`)
- `apps/frontend/scripts/runSwarmTests.ts` (imports `SwarmTaskDecomposer`)
- `apps/frontend/src/features/swarm/index.ts` (re-export)

Backend, Electron, scheduler, voice, Blender, and Red Panda modules have **0** references to `.nova_swarm_workspace`.

---

## 3. Risk Analysis

- **Hardcoded Paths:** Yes — all 3 paths in `swarmTaskDecomposer.ts` are hardcoded Windows absolute paths pointing into `apps/frontend/.nova_swarm_workspace`.
- **Runtime Behavior:** Moving the directory without updating lines `61`, `78`, and `114` would cause `filesystem.read_file` to fail (or `filesystem.create_directory` to recreate the old folder under `apps/frontend/`).
- **User Data:** No user data — only the `61`-byte generated `README.txt`.
- **Workspace Security Boundary:** `data/swarm_workspace/` remains inside the repository workspace root (`C:\Projects\Nova-AI`).

---

## 4. Proposed Migration Manifest (Not Executed)

| Action | Path / Lines | Change |
|---|---|---|
| Move directory | `apps/frontend/.nova_swarm_workspace/` → `data/swarm_workspace/` | Preserve `README.txt` |
| Update line 61 | `apps/frontend/src/features/swarm/planner/swarmTaskDecomposer.ts` | `'c:\\Projects\\Nova-AI\\data\\swarm_workspace'` |
| Update line 78 | `apps/frontend/src/features/swarm/planner/swarmTaskDecomposer.ts` | `'c:\\Projects\\Nova-AI\\data\\swarm_workspace\\README.txt'` |
| Update line 114 | `apps/frontend/src/features/swarm/planner/swarmTaskDecomposer.ts` | `'c:\\Projects\\Nova-AI\\data\\swarm_workspace\\README.txt'` |

- **Rollback Procedure:** Move `data/swarm_workspace/` back to `apps/frontend/.nova_swarm_workspace/` and revert lines `61`, `78`, and `114` of `swarmTaskDecomposer.ts`.
- **Validation Commands:**
  - `node ./node_modules/typescript/bin/tsc --noEmit` (in `apps/frontend`) → exit `0`
  - `node ./node_modules/tsx/dist/cli.mjs scripts/runSwarmTests.ts` (in `apps/frontend`) → verify swarm workspace creation/read/write succeeds at `data/swarm_workspace/`
