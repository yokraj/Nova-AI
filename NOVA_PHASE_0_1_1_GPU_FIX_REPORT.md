# Nova AI — Phase 0.1.1 GPU Scheduler Correction Report

**Date:** 2026-12-22  
**Target File:** [apps/backend/app/ai/orchestrator/gpu_scheduler.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/orchestrator/gpu_scheduler.py)

---

## 1. Root Cause

`query_gpu()` in [apps/backend/app/inference/gpu_scheduler.py](file:///C:/Projects/Nova-AI/apps/backend/app/inference/gpu_scheduler.py#L97-L125) returns `List[GPUInfo]` where each `GPUInfo` exposes `device_name`, `vram_total_mb`, and `vram_free_mb`.  
`GPUScheduler.__init__()` previously accessed `gpu.name` directly on the returned `list` without unpacking or handling list/exception/field contracts, causing:

`AttributeError: 'list' object has no attribute 'name'`

---

## 2. Exact Changes Made

Updated [apps/backend/app/ai/orchestrator/gpu_scheduler.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/orchestrator/gpu_scheduler.py):
- Unpacked `gpus = query_gpu()` safely inside `try/except`:
  - **One GPU:** uses `gpus[0]`.
  - **Multiple GPUs:** selects the GPU with highest `vram_free_mb` (`max(gpus, key=lambda g: g.vram_free_mb)`) and stores `self._gpus`.
  - **Empty list or exception:** falls back cleanly to `"CPU / No Discrete GPU Detected"` with `total_vram_mb = 0` and `allocated_vram_mb = 0.0` (no RTX 4090 or fabricated telemetry).
- Mapped actual `GPUInfo` (`device_name`, `vram_total_mb`, `vram_free_mb`) and `RAMInfo` (`total_mb`, `available_mb`) attributes.
- Preserved explicit `total_vram_mb`, `total_ram_mb`, and `safety_margin_mb` constructor overrides and all `IGPUScheduler` methods (`get_telemetry`, `prepare_resource`, `mark_model_loaded`, `mark_model_unloaded`).
- Adjusted default `vram_mb` step in `mark_model_loaded` / `mark_model_unloaded` / `prepare_resource` from `4096.0` to `2500.0` (`qwen3:4b` footprint) and clamped `allocated_vram_mb` safely at `>= 0.0`.

---

## 3. Hardware Detection Results (Runtime Verified)

Command executed: inline Python check against `app.ai.orchestrator.gpu_scheduler.GPUScheduler`
- **Real GPU:** `NVIDIA GeForce RTX 3050 6GB Laptop GPU`, `vram_total_mb=6144.0`, `vram_used_mb=1417.0`
- **Real RAM:** `ram_total_mb=16068.0`, `ram_used_mb=11911.0`
- **Constructor override (`total_vram_mb=24576, total_ram_mb=32768`):** `24576.0`, `32768.0`
- **6 GB allocation/eviction:** `mark_model_loaded('qwen3:4b', 2500.0)` + `prepare_resource('moondream:latest', 1740)` evicted `qwen3:4b` and returned `OK: True`
- **Empty list (`[]`) fallback:** `CPU / No Discrete GPU Detected`, `vram_total_mb=0.0`
- **Multi-GPU selection:** selected `GPU-B` (`8192.0` MiB, highest free VRAM)
- **Exception fallback:** `CPU / No Discrete GPU Detected`, `vram_total_mb=0.0`

---

## 4. Focused `pytest` Results

Command executed:
```powershell
cd C:\Projects\Nova-AI\apps\backend; C:\Projects\Nova-AI\apps\backend\.venv\Scripts\python.exe -m pytest tests/test_multi_model_orchestrator.py -v --tb=short
```
**Result:** **5 passed, 1 failed** (improved from 3 failed / 3 passed):
- `test_provider_plugin_factory` — **PASSED**
- `test_intelligent_model_router_10_categories` — **PASSED**
- `test_model_installer_and_benchmark_engine` — **PASSED**
- `test_prompt_optimizer` — **PASSED**
- `test_universal_ai_orchestrator_engine_facade` — **PASSED**
- `test_gpu_scheduler_telemetry_and_oom_prevention` — **FAILED** at `tests/test_multi_model_orchestrator.py:34`:
  `AssertionError: assert 0 >= 1` on `telemetry.active_models_loaded`, because the pre-existing test expects `_loaded_models` to be pre-populated with hardcoded models on initialization rather than starting empty (`[]`) when no models have been loaded.

---

## 5. Remaining Risks

1. `tests/test_multi_model_orchestrator.py:34` still expects fabricated initial `active_models_loaded` entries on a fresh `GPUScheduler` instance (outside the single-file boundary of this task).
2. `GPUTelemetry.cpu_utilization_percent` (`14.2`) and `temperature_celsius` (`52.0`) remain static fields in `get_telemetry()`.
3. Only focused orchestrator tests were run; the full repository test suite was not re-run.
