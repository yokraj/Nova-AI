# Nova AI — Swarm V1.1.6: Main-Process Runtime Bundling Audit

**Date:** 2026-12-27  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only (0 source or config files modified)  
**FINAL VERDICT:** **PASS (Option A — Dedicated `esbuild` CJS Bundle Empirically Verified)**

---

## 1. Empirical Bundling Proof

Ran `esbuild` (`platform: 'node'`, `format: 'cjs'`, `target: 'node20'`, `external: ['electron']`) on a synthetic entry importing both `SwarmOrchestrator` and `NativeBridgeServer` / `computeNativeBridgeArgsHash` from `apps/frontend/src/features/`:

```text
swarm_bundle_probe.cjs  230.9kb
Done in 49ms
ESBUILD_BUNDLE_OK
```

- **Errors / Warnings:** `0`
- **Source edits required:** `0` (`esbuild` resolves all `.js`-specifier TypeScript imports cleanly).
- **Native binary addons required:** `0` (uses standard Node built-ins only).

---

## 2. Option A / B / C Comparison

| Option | Feasibility | Pros | Cons |
|---|---|---|---|
| **A. Dedicated `esbuild` CJS bundle** | **PASS (Recommended)** | `49 ms` build, `230.9 KB` single file, zero source edits, directly `require()`-able by Electron `dist/main.js` | Adds 1 small build step to `apps/desktop/package.json` |
| B. Separate ESM runtime bundle | Partial | Matches frontend ESM | Electron `main.ts` compiles to CommonJS (`"module": "CommonJS"`), requiring dynamic `import()` |
| C. Shared workspace package (`packages/swarm-runtime`) | Partial | Cleaner long-term monorepo boundary | High move/refactor scope across existing imports and tests |

---

## 3. Recommended Minimal Implementation (Not Executed)

1. Add a small `apps/desktop/scripts/bundle-swarm.cjs` build step outputting `apps/desktop/dist/swarmRuntime.cjs` (using `esbuild` with `platform: 'node'`, `format: 'cjs'`, `external: ['electron']`).
2. Add a thin `apps/desktop/src/swarmRuntime.d.ts` declaration for TypeScript (`main.ts`).
3. Update `apps/desktop/src/main.ts` to own one `NativeBridgeServer` instance (ephemeral CSPRNG `approvalSecret`, disposed on `will-quit`), run `SwarmOrchestrator` using `SwarmApprovalBroker`, mint single-use `nbappr_v1.*` tokens strictly inside main after explicit user `approved: true`, and stream sanitized `nova:swarm:event` / `nova:swarm:approval-request` events to `SwarmExecutionPanel.tsx`.
4. Update `apps/desktop/package.json` `"build"` script to run `tsc -p tsconfig.json && node scripts/bundle-swarm.cjs`.
