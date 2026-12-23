# Nova AI — Repository Organization Step 6 Audit (READ-ONLY)

**Date:** 2026-12-23  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only (0 directories/files deleted, moved, or modified)  
**Source List:** `NOVA_REPOSITORY_ORGANIZATION_STEP_4_AUDIT.md` (15 empty directories)

---

## 1. Empty Directory Audit Table

All `15` directories were confirmed `exists=True` and `empty=True` (`0` child files or folders).

| Exact Directory Path | Empty | Code / Config Hits | Classification | Risk | Recommended Action |
|---|---|---|---|---|---|
| `.qodo/agents` | Yes | `0` | **SAFE_TO_REMOVE** | Low | Safe to remove (unused external IDE tool folder) |
| `.qodo/workflows` | Yes | `0` | **SAFE_TO_REMOVE** | Low | Safe to remove (unused external IDE tool folder) |
| `apps/backend/app/database/migrations` | Yes | `0` | **SAFE_TO_REMOVE** | Low | Safe to remove (superseded by `apps/backend/alembic/versions/`) |
| `plugins` | Yes | `plugin_bridge.py`, `test_plugin_engine.py`, `vite.config.ts`, `eslint.config.js` | **KEEP_ARCHITECTURE** | Low | Keep (runtime/convention plugin root) |
| `apps/backend/plugins` | Yes | `0` exact path hits | **KEEP_ARCHITECTURE** | Low | Keep (backend plugin directory scaffold) |
| `apps/backend/scripts` | Yes | `0` exact path hits | **KEEP_ARCHITECTURE** | Low | Keep (backend developer script convention) |
| `apps/browser-extension` | Yes | `0` exact path hits | **KEEP_ARCHITECTURE** | Low | Keep (reserved workspace app under `apps/*`) |
| `docs/adr` | Yes | `0` | **KEEP_ARCHITECTURE** | Low | Keep (standard ADR docs folder) |
| `docs/api` | Yes | `0` | **KEEP_ARCHITECTURE** | Low | Keep (standard API docs folder) |
| `docs/diagrams` | Yes | `0` | **KEEP_ARCHITECTURE** | Low | Keep (standard architecture diagrams folder) |
| `docs/engineering-bible` | Yes | `0` | **KEEP_ARCHITECTURE** | Low | Keep (planned engineering docs folder) |
| `packages/config` | Yes | `pnpm-workspace.yaml` (`packages/*`) | **KEEP_TOOLING** | Low | Keep (monorepo workspace slot) |
| `packages/sdk` | Yes | `pnpm-workspace.yaml` (`packages/*`) | **KEEP_TOOLING** | Low | Keep (monorepo workspace slot) |
| `packages/shared` | Yes | `pnpm-workspace.yaml` (`packages/*`), `architecture_engine.py` | **KEEP_TOOLING** | Low | Keep (referenced in architecture engine & workspace glob) |
| `packages/ui` | Yes | `pnpm-workspace.yaml` (`packages/*`) | **KEEP_TOOLING** | Low | Keep (monorepo workspace slot) |

---

## 2. Summary

- **`SAFE_TO_REMOVE` (`3`):** `.qodo/agents`, `.qodo/workflows`, `apps/backend/app/database/migrations`.
- **`KEEP_ARCHITECTURE` (`8`):** `plugins`, `apps/backend/plugins`, `apps/backend/scripts`, `apps/browser-extension`, `docs/adr`, `docs/api`, `docs/diagrams`, `docs/engineering-bible`.
- **`KEEP_TOOLING` (`4`):** `packages/config`, `packages/sdk`, `packages/shared`, `packages/ui`.
- **Protected Areas:** None touched. Step 7 was not started.
