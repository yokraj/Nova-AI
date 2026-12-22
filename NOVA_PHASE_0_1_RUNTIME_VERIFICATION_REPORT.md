# Nova AI — Phase 0.1 Runtime Verification Report

**Verification Date:** 2026-12-22  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Focused, non-destructive runtime verification (no source files modified, no full test suite run, no services restarted)

---

## Summary Verdicts

| Fix | Target File | Verdict | Summary |
|---|---|---|---|
| 1. STT `asyncio` fix | `apps/backend/app/ai/voice/stt_engine.py` | **PASS** | No local `asyncio` shadow; `asyncio.to_thread()` fallback to `.venv-stt` executed cleanly (`5/5` passed in `test_stt_engine.py`) |
| 2. Secondary GPU scheduler | `apps/backend/app/ai/orchestrator/gpu_scheduler.py` | **FAIL** | `GPUScheduler.__init__` failed at line 21 (`AttributeError: 'list' object has no attribute 'name'`) because `app.inference.gpu_scheduler.query_gpu()` returns `List[GPUInfo]`, not a single `GPUInfo` |

---

## 1. Commands Executed

1. **STT focused pytest suite:**
   ```powershell
   cd C:\Projects\Nova-AI\apps\backend; C:\Projects\Nova-AI\apps\backend\.venv\Scripts\python.exe -m pytest tests/test_stt_engine.py -v --tb=short
   ```
2. **STT AST check & `GPUScheduler` runtime hardware check:**
   ```powershell
   cd C:\Projects\Nova-AI\apps\backend; C:\Projects\Nova-AI\apps\backend\.venv\Scripts\python.exe -c "import ast, asyncio, inspect; import app.ai.voice.stt_engine as stt_mod; from app.ai.orchestrator.gpu_scheduler import GPUScheduler; ..."
   ```
3. **Multi-model orchestrator focused pytest suite:**
   ```powershell
   cd C:\Projects\Nova-AI\apps\backend; C:\Projects\Nova-AI\apps\backend\.venv\Scripts\python.exe -m pytest tests/test_multi_model_orchestrator.py -v --tb=short
   ```

---

## 2. Actual Outputs

### Command 1 (`test_stt_engine.py`) — Exit Code `0`
```text
tests/test_stt_engine.py::test_local_stt_availability PASSED             [ 20%]
tests/test_stt_engine.py::test_local_stt_real_transcription PASSED       [ 40%]
tests/test_stt_engine.py::test_stt_failure_on_empty_audio PASSED         [ 60%]
tests/test_stt_engine.py::test_stt_failure_on_corrupted_audio PASSED     [ 80%]
tests/test_stt_engine.py::test_no_cloud_stt_guarantee PASSED             [100%]
======================== 5 passed, 1 warning in 5.94s =========================
```

### Command 2 (STT AST + `GPUScheduler` check) — Exit Code `1`
```text
Traceback (most recent call last):
  File "<string>", line 16, in <module>
    sched = GPUScheduler()
  File "C:\Projects\Nova-AI\apps\backend\app\ai\orchestrator\gpu_scheduler.py", line 21, in __init__
    self._gpu_name = gpu.name
                     ^^^^^^^^
AttributeError: 'list' object has no attribute 'name'
STT_MODULE_ASYNCIO: True LOCAL_ASYNCIO_IMPORTS: []
```

### Command 3 (`test_multi_model_orchestrator.py`) — Exit Code `1`
```text
tests/test_multi_model_orchestrator.py::test_provider_plugin_factory PASSED [ 16%]
tests/test_multi_model_orchestrator.py::test_gpu_scheduler_telemetry_and_oom_prevention FAILED [ 33%]
tests/test_multi_model_orchestrator.py::test_intelligent_model_router_10_categories FAILED [ 50%]
tests/test_multi_model_orchestrator.py::test_model_installer_and_benchmark_engine PASSED [ 66%]
tests/test_multi_model_orchestrator.py::test_prompt_optimizer PASSED     [ 83%]
tests/test_multi_model_orchestrator.py::test_universal_ai_orchestrator_engine_facade FAILED [100%]
=================== 3 failed, 3 passed, 1 warning in 2.36s ====================
```

---

## 3. STT Verification Results (**PASS**)

- Module-level `asyncio` import is present (`STT_MODULE_ASYNCIO: True`).
- AST inspection of `LocalSTTEngine.transcribe()` confirmed zero local `import asyncio` statements (`LOCAL_ASYNCIO_IMPORTS: []`).
- `test_local_stt_real_transcription` passed (`5/5` in `test_stt_engine.py`), proving that the `faster_whisper` `ImportError` fallback to `asyncio.to_thread(subprocess.run, ...)` with `.venv-stt` executes without `UnboundLocalError`.

---

## 4. GPU, RAM Detection, and RTX 3050 Compatibility Results (**FAIL**)

- **Blocked by runtime defect in `apps/backend/app/ai/orchestrator/gpu_scheduler.py:21`:**
  - `query_gpu()` in `app.inference.gpu_scheduler` returns a `List[GPUInfo]` (`gpus[0]` for the primary GPU), not a scalar `GPUInfo`.
  - Because `GPUScheduler.__init__()` accessed `gpu.name`, `gpu.total_mib`, and `gpu.free_mib` directly on the returned list, instantiating `GPUScheduler()` (both with defaults and with `total_vram_mb=24576`) immediately crashed with `AttributeError: 'list' object has no attribute 'name'`.
  - Consequently, RTX 3050 6GB detection, RAM detection, constructor overrides, and 6 GB VRAM allocation behavior inside `apps/backend/app/ai/orchestrator/gpu_scheduler.py` are **FAIL / unverified at runtime** until `gpus = query_gpu(); gpu = gpus[0] if gpus else ...` is fixed.

---

## 5. Failures and Remaining Risks

1. **Immediate Fix Needed:** Update `apps/backend/app/ai/orchestrator/gpu_scheduler.py` lines 18–30 to unpack `gpus = query_gpu()` (`gpu = gpus[0]` with safe empty-list fallback) before accessing `.name`, `.total_mib`, and `.free_mib`, then re-run `test_multi_model_orchestrator.py` and the RTX 3050 inline check.
2. **Risk:** Any component instantiating `UniversalAIOrchestratorEngine` or `UniversalAIOrchestratorManager` will currently crash at startup due to this `AttributeError`.
