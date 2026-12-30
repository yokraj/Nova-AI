"""Multi-Step Browser Workflow Engine (Browser Automation V2).

Orchestrates planned browser tasks through existing UnifiedToolRegistry,
BrowserController/ChromeCDPBrowserProvider, ServerApprovalManager, and DurableCheckpointStore.
"""

from __future__ import annotations

import asyncio
from dataclasses import asdict, dataclass, field
from enum import Enum
import re
import threading
import time
from typing import Any, Dict, List, Optional
import uuid
import structlog

from app.ai.automation.browser_controller import sanitize_untrusted_web_payload
from app.ai.kernel.durable_checkpoint_store import (
    DurableCheckpointStore,
    LongHorizonTaskCheckpoint,
    redact_secrets,
)
from app.intelligence.unified_tool_registry import (
    ToolPermissionLevel,
    UnifiedToolRegistry,
)
from app.security.approval_manager import approval_manager
from app.security.workspace_guard import WorkspaceSecurityGuard

logger = structlog.get_logger("browser_workflow")

AUTH_TEXT_PATTERNS = (
    r"\b(?:please\s+)?sign\s+in\s+to\s+continue\b",
    r"\b(?:please\s+)?log\s+in\s+to\s+continue\b",
    r"\bsession\s+expired\b",
    r"\bplease\s+authenticate\b",
    r"\benter\s+(?:your\s+)?password\b",
    r"\btwo[- ]factor\b",
    r"\b2fa\b",
    r"\bone[- ]time\s+password\b",
    r"\bverification\s+code\b",
    r"\bcaptcha\b",
    r"\bverify\s+you\s+are\s+human\b",
    r"\btype\s+the\s+characters\s+you\s+see\b",
)

AUTH_URL_HINTS = ("/login", "/signin", "/auth", "/oauth", "/sso", "/checkpoint", "/challenge", "/validatecaptcha")

CONSEQUENTIAL_KEYWORDS = (
    "submit",
    "send",
    "email",
    "message",
    "purchase",
    "order",
    "buy",
    "checkout",
    "pay",
    "delete",
    "remove",
    "modify",
    "update",
    "upload",
    "share",
)


class BrowserWorkflowState(str, Enum):
    PENDING = "PENDING"
    RUNNING = "RUNNING"
    PAUSED = "PAUSED"
    AWAITING_AUTH = "AWAITING_AUTH"
    AWAITING_APPROVAL = "AWAITING_APPROVAL"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"
    CANCELLED = "CANCELLED"


@dataclass
class BrowserWorkflowStep:
    step_id: str
    tool_name: str
    arguments: Dict[str, Any]
    description: str
    idempotent: bool = True
    consequential: bool = False
    observe_after: bool = False
    status: str = "pending"  # pending | completed | failed | blocked | skipped
    preview: str = ""
    approval_id: Optional[str] = None
    attempts: int = 0
    error: Optional[str] = None
    result: Optional[Dict[str, Any]] = None

    def to_dict(self) -> Dict[str, Any]:
        return redact_secrets(asdict(self))

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "BrowserWorkflowStep":
        valid = cls.__dataclass_fields__.keys()
        return cls(**{k: v for k, v in data.items() if k in valid})


@dataclass
class BrowserWorkflowExecution:
    workflow_id: str
    goal: str
    owner_user_id: str
    agent_plan_id: Optional[str] = None
    scheduled_run_id: Optional[str] = None
    mode: str = "linear"  # "linear" | "adaptive"
    state: BrowserWorkflowState = BrowserWorkflowState.PENDING
    steps: List[BrowserWorkflowStep] = field(default_factory=list)
    current_step_index: int = 0
    pending_approval_id: Optional[str] = None
    pending_action_preview: Optional[str] = None
    auth_prompt: Optional[str] = None
    recovery_explanation: Optional[str] = None
    extracted_results: List[Dict[str, Any]] = field(default_factory=list)
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)

    @property
    def progress_percent(self) -> float:
        if not self.steps:
            return 100.0 if self.state == BrowserWorkflowState.COMPLETED else 0.0
        done = sum(1 for s in self.steps if s.status == "completed")
        return round((done / len(self.steps)) * 100.0, 1)


def detect_auth_or_challenge(observation: Dict[str, Any]) -> Optional[Dict[str, str]]:
    """Detects login screens, expired sessions, MFA, or CAPTCHA from sanitized page observations.

    Never reads, extracts, or logs credentials/cookies/OTPs.
    """
    if not isinstance(observation, dict):
        return None

    url = str(observation.get("url") or "").lower()
    title = str(observation.get("title") or "").lower()
    body = str(observation.get("bodyText") or "").lower()
    forms = observation.get("forms") or []

    # Check password inputs in observed forms/interactive elements
    for form in forms if isinstance(forms, list) else []:
        if isinstance(form, dict):
            inputs = form.get("inputs") or form.get("fields") or []
            for inp in inputs if isinstance(inputs, list) else []:
                if isinstance(inp, dict) and str(inp.get("type") or "").lower() == "password":
                    return {
                        "reason": "AUTH_PASSWORD_FIELD",
                        "message": "Authentication required (password input detected). Complete login in Chrome, then resume.",
                    }

    if any(hint in url for hint in AUTH_URL_HINTS):
        return {
            "reason": "AUTH_URL_REDIRECT",
            "message": f"Browser navigated to authentication page ({observation.get('url')}). Complete sign-in in Chrome, then resume.",
        }

    combined = f"{title}\n{body}"
    for pattern in AUTH_TEXT_PATTERNS:
        if re.search(pattern, combined, re.IGNORECASE):
            kind = "CAPTCHA_OR_CHALLENGE" if ("captcha" in pattern or "human" in pattern) else "AUTH_OR_SESSION_EXPIRED"
            return {
                "reason": kind,
                "message": "Authentication, session renewal, or human verification challenge detected. Complete it manually in Chrome, then resume.",
            }
    return None


def _build_preview(tool_name: str, arguments: Dict[str, Any], description: str) -> str:
    safe_args = redact_secrets(arguments)
    return f"{description} [tool={tool_name}, args={safe_args}]"


def plan_browser_task(goal: str) -> List[BrowserWorkflowStep]:
    """Breaks a natural-language browser task into ordered, explicit browser tool steps."""
    steps: List[BrowserWorkflowStep] = []
    idx = 1
    goal_clean = goal.strip()
    g_lower = goal_clean.lower()

    urls = re.findall(r"https?://[^\s,;'\"]+", goal_clean, flags=re.IGNORECASE)
    for u in urls:
        args = {"url": u}
        desc = f"Navigate browser to {u}"
        steps.append(
            BrowserWorkflowStep(
                step_id=f"bstep_{idx}",
                tool_name="browser_navigate",
                arguments=args,
                description=desc,
                idempotent=True,
                consequential=False,
                observe_after=True,
                preview=_build_preview("browser_navigate", args, desc),
            )
        )
        idx += 1

    # Tab management cues
    if "list tab" in g_lower or "list open tab" in g_lower:
        args = {"action": "list"}
        desc = "List active browser tabs"
        steps.append(
            BrowserWorkflowStep(
                step_id=f"bstep_{idx}",
                tool_name="browser_tabs",
                arguments=args,
                description=desc,
                idempotent=True,
                consequential=False,
                preview=_build_preview("browser_tabs", args, desc),
            )
        )
        idx += 1

    # Form filling cue: e.g. fill username=alice, note=hello OR fill form
    kv_pairs = re.findall(r"\b([a-zA-Z_][a-zA-Z0-9_\-]*)\s*=\s*['\"]?([^,'\";]+)['\"]?", goal_clean)
    if ("fill" in g_lower or kv_pairs) and kv_pairs:
        fields = {k: v.strip() for k, v in kv_pairs if k.lower() not in {"url", "tab_id", "filename"}}
        if fields:
            args = {"fields": fields}
            desc = f"Fill form fields ({', '.join(fields.keys())}) without submitting"
            steps.append(
                BrowserWorkflowStep(
                    step_id=f"bstep_{idx}",
                    tool_name="browser_fill_form",
                    arguments=args,
                    description=desc,
                    idempotent=False,
                    consequential=False,
                    observe_after=True,
                    preview=_build_preview("browser_fill_form", args, desc),
                )
            )
            idx += 1

    # Download cue: e.g. download <url> as <filename>
    dl_match = re.search(r"\bdownload\b.*?(https?://[^\s,;'\"]+).*?(?:to|as|into)\s+['\"]?([^\s,;'\"]+)['\"]?", goal_clean, re.IGNORECASE)
    if dl_match:
        dl_url, dl_file = dl_match.group(1), dl_match.group(2)
        args = {"url": dl_url, "filename": dl_file}
        desc = f"Download file to workspace path {dl_file}"
        steps.append(
            BrowserWorkflowStep(
                step_id=f"bstep_{idx}",
                tool_name="browser_download",
                arguments=args,
                description=desc,
                idempotent=False,
                consequential=True,
                preview=_build_preview("browser_download", args, desc),
            )
        )
        idx += 1

    # Extract / search / inspect cue
    if any(k in g_lower for k in ("extract", "search", "find", "summarize", "inspect", "read", "check")):
        q_match = re.search(r"(?:extract|search|find|check)\s+(?:for\s+)?['\"]?([^'\".]+)['\"]?", goal_clean, re.IGNORECASE)
        query = q_match.group(1).strip() if q_match else goal_clean[:120]
        args = {"query": query}
        desc = f"Extract visible webpage information matching '{query[:60]}'"
        steps.append(
            BrowserWorkflowStep(
                step_id=f"bstep_{idx}",
                tool_name="browser_extract",
                arguments=args,
                description=desc,
                idempotent=True,
                consequential=False,
                preview=_build_preview("browser_extract", args, desc),
            )
        )
        idx += 1

    # Consequential submission / message / order / delete / upload cues
    if any(re.search(rf"\b{kw}\b", g_lower) for kw in CONSEQUENTIAL_KEYWORDS):
        args = {}
        desc = "Submit active form / perform consequential browser action"
        steps.append(
            BrowserWorkflowStep(
                step_id=f"bstep_{idx}",
                tool_name="browser_submit_form",
                arguments=args,
                description=desc,
                idempotent=False,
                consequential=True,
                observe_after=True,
                preview=_build_preview("browser_submit_form", args, desc),
            )
        )
        idx += 1

    # Always ensure at least an observation step if no explicit steps matched
    if not steps:
        steps.append(
            BrowserWorkflowStep(
                step_id="bstep_1",
                tool_name="browser_observe",
                arguments={},
                description="Observe active browser page state",
                idempotent=True,
                consequential=False,
                preview=_build_preview("browser_observe", {}, "Observe active browser page state"),
            )
        )

    return steps


class BrowserWorkflowExecutor:
    """Executes multi-step browser workflows with checkpoints, auth awareness, and isolated approvals."""

    _instance: Optional["BrowserWorkflowExecutor"] = None
    _instance_lock = threading.Lock()

    @classmethod
    def get_instance(
        cls,
        tool_registry: Optional[UnifiedToolRegistry] = None,
        checkpoint_store: Optional[DurableCheckpointStore] = None,
    ) -> "BrowserWorkflowExecutor":
        """Returns the application-scoped shared BrowserWorkflowExecutor singleton."""
        if cls._instance is None:
            with cls._instance_lock:
                if cls._instance is None:
                    cls._instance = cls(
                        tool_registry=tool_registry,
                        checkpoint_store=checkpoint_store,
                    )
        return cls._instance

    @classmethod
    def reset_instance(cls) -> None:
        """Clears the cached singleton instance (primarily for test isolation)."""
        with cls._instance_lock:
            cls._instance = None

    def __init__(
        self,
        tool_registry: Optional[UnifiedToolRegistry] = None,
        checkpoint_store: Optional[DurableCheckpointStore] = None,
        max_idempotent_retries: int = 1,
    ) -> None:
        self.tools = tool_registry or UnifiedToolRegistry()
        if checkpoint_store is not None:
            self.checkpoints = checkpoint_store
        else:
            cp_dir = WorkspaceSecurityGuard().resolve_workspace_path("data/checkpoints/browser_v2")
            self.checkpoints = DurableCheckpointStore(storage_dir=cp_dir)
        self.max_idempotent_retries = max_idempotent_retries
        self._workflows: Dict[str, BrowserWorkflowExecution] = {}
        self._pause_requested: Dict[str, bool] = {}
        self._cancel_requested: Dict[str, bool] = {}
        self._adaptive_events: Dict[str, tuple[asyncio.Event, asyncio.Event]] = {}
        self._in_flight: set[str] = set()

    def _assert_owner(self, wf: BrowserWorkflowExecution, user_id: str) -> None:
        if not user_id or wf.owner_user_id != user_id:
            raise PermissionError(f"Access denied: workflow '{wf.workflow_id}' belongs to another user.")

    def _save_checkpoint(self, wf: BrowserWorkflowExecution) -> None:
        wf.updated_at = time.time()
        cp = LongHorizonTaskCheckpoint(
            task_id=wf.workflow_id,
            user_goal=wf.goal,
            durable_state=wf.state.value,
            completed_nodes=[s.step_id for s in wf.steps if s.status == "completed"],
            running_nodes=[wf.steps[wf.current_step_index].step_id] if wf.current_step_index < len(wf.steps) and wf.state == BrowserWorkflowState.RUNNING else [],
            failed_nodes=[s.step_id for s in wf.steps if s.status == "failed"],
            waiting_nodes=[s.step_id for s in wf.steps if s.status == "blocked"],
            world_state_references={
                "owner_user_id": wf.owner_user_id,
                "agent_plan_id": wf.agent_plan_id,
                "scheduled_run_id": wf.scheduled_run_id,
                "mode": wf.mode,
                "current_step_index": wf.current_step_index,
                "pending_approval_id": wf.pending_approval_id,
                "pending_action_preview": wf.pending_action_preview,
                "auth_prompt": wf.auth_prompt,
                "recovery_explanation": wf.recovery_explanation,
                "steps": [s.to_dict() for s in wf.steps],
            },
            verification_status="VERIFIED" if wf.state == BrowserWorkflowState.COMPLETED else wf.state.value,
        )
        self.checkpoints.save_checkpoint(cp)

    def load_workflow(self, workflow_id: str, user_id: str) -> Optional[BrowserWorkflowExecution]:
        """Retrieves workflow from memory or durable checkpoint storage, enforcing owner check."""
        wf = self._workflows.get(workflow_id)
        if wf is not None:
            self._assert_owner(wf, user_id)
            return wf

        cp = self.checkpoints.load_checkpoint(workflow_id)
        if not cp:
            return None
        refs = cp.world_state_references or {}
        owner = str(refs.get("owner_user_id") or "")
        if not user_id or owner != user_id:
            raise PermissionError(f"Access denied: checkpoint '{workflow_id}' belongs to another user.")

        steps = [BrowserWorkflowStep.from_dict(s) for s in refs.get("steps", [])]
        restored_state = BrowserWorkflowState(cp.durable_state)
        recovery = refs.get("recovery_explanation")
        # Normalize interrupted RUNNING checkpoints to PAUSED after restart to prevent duplicate execution
        if restored_state == BrowserWorkflowState.RUNNING:
            restored_state = BrowserWorkflowState.PAUSED
            if not recovery:
                recovery = "Restored from durable checkpoint after application restart; ready to resume."

        restored_extracted = [
            s.result
            for s in steps
            if s.status == "completed"
            and s.tool_name in {"browser_observe", "browser_extract"}
            and isinstance(s.result, dict)
        ]

        wf = BrowserWorkflowExecution(
            workflow_id=cp.task_id,
            goal=cp.user_goal,
            owner_user_id=owner,
            agent_plan_id=refs.get("agent_plan_id"),
            scheduled_run_id=refs.get("scheduled_run_id"),
            mode=str(refs.get("mode") or "linear"),
            state=restored_state,
            steps=steps,
            current_step_index=int(refs.get("current_step_index", 0)),
            pending_approval_id=refs.get("pending_approval_id"),
            pending_action_preview=refs.get("pending_action_preview"),
            auth_prompt=refs.get("auth_prompt"),
            recovery_explanation=recovery,
            extracted_results=restored_extracted,
            created_at=cp.created_at,
            updated_at=cp.updated_at,
        )
        self._workflows[workflow_id] = wf
        return wf

    def list_workflows(self, user_id: str) -> List[BrowserWorkflowExecution]:
        """Lists workflows owned by user_id across memory and durable disk checkpoints."""
        if not user_id:
            return []

        found: Dict[str, BrowserWorkflowExecution] = {}
        for wf_id, wf in self._workflows.items():
            if wf.owner_user_id == user_id:
                found[wf_id] = wf

        cp_dir = self.checkpoints.storage_dir
        if cp_dir.exists():
            for path in cp_dir.glob("bwf_*.json"):
                wf_id = path.stem
                if wf_id in found:
                    continue
                try:
                    restored = self.load_workflow(wf_id, user_id=user_id)
                    if restored is not None and restored.owner_user_id == user_id:
                        found[wf_id] = restored
                except PermissionError:
                    # Skip workflows owned by other users
                    continue
                except Exception as exc:
                    logger.warning("Failed to restore browser workflow checkpoint", workflow_id=wf_id, error=str(exc))

        return sorted(found.values(), key=lambda w: w.updated_at, reverse=True)

    def get_workflow_by_agent_plan(self, agent_plan_id: str, user_id: str) -> Optional[BrowserWorkflowExecution]:
        """Finds a user-owned browser workflow associated with an AgentExecutionEngine plan_id."""
        if not agent_plan_id or not user_id:
            return None
        for wf in self.list_workflows(user_id):
            if wf.agent_plan_id == agent_plan_id:
                return wf
        return None

    def get_workflow_by_scheduled_run(self, scheduled_run_id: str, user_id: str) -> Optional[BrowserWorkflowExecution]:
        """Finds a user-owned browser workflow associated with a ScheduledTaskRunModel ID."""
        if not scheduled_run_id or not user_id:
            return None
        for wf in self.list_workflows(user_id):
            if wf.scheduled_run_id == scheduled_run_id:
                return wf
        return None

    def create_workflow(
        self,
        goal: str,
        user_id: str,
        steps: Optional[List[BrowserWorkflowStep]] = None,
        agent_plan_id: Optional[str] = None,
        scheduled_run_id: Optional[str] = None,
        adaptive: bool = False,
    ) -> BrowserWorkflowExecution:
        if not user_id:
            raise ValueError("Authenticated user_id is required to create a browser workflow.")
        wf_id = f"bwf_{uuid.uuid4().hex[:12]}"
        if adaptive:
            planned: List[BrowserWorkflowStep] = []
            mode = "adaptive"
        else:
            planned = steps if steps is not None else plan_browser_task(goal)
            mode = "linear"
        for s in planned:
            if not s.preview:
                s.preview = _build_preview(s.tool_name, s.arguments, s.description)
        wf = BrowserWorkflowExecution(
            workflow_id=wf_id,
            goal=goal,
            owner_user_id=user_id,
            agent_plan_id=agent_plan_id,
            scheduled_run_id=scheduled_run_id,
            mode=mode,
            state=BrowserWorkflowState.PENDING,
            steps=planned,
        )
        self._workflows[wf_id] = wf
        self._pause_requested[wf_id] = False
        self._cancel_requested[wf_id] = False
        self._save_checkpoint(wf)
        return wf

    def pause(self, workflow_id: str, user_id: str) -> BrowserWorkflowExecution:
        wf = self.load_workflow(workflow_id, user_id)
        if not wf:
            raise KeyError(f"Workflow '{workflow_id}' not found.")
        self._pause_requested[workflow_id] = True
        evs = self._adaptive_events.get(workflow_id)
        if evs:
            evs[1].set()
        if wf.state in (BrowserWorkflowState.PENDING, BrowserWorkflowState.RUNNING):
            wf.state = BrowserWorkflowState.PAUSED
            self._save_checkpoint(wf)
        return wf

    def cancel(self, workflow_id: str, user_id: str) -> BrowserWorkflowExecution:
        wf = self.load_workflow(workflow_id, user_id)
        if not wf:
            raise KeyError(f"Workflow '{workflow_id}' not found.")
        self._cancel_requested[workflow_id] = True
        evs = self._adaptive_events.get(workflow_id)
        if evs:
            evs[0].set()
        if wf.state not in (BrowserWorkflowState.COMPLETED, BrowserWorkflowState.CANCELLED):
            wf.state = BrowserWorkflowState.CANCELLED
            wf.recovery_explanation = "Workflow cancelled by user."
            self._save_checkpoint(wf)
        return wf

    async def start(
        self,
        goal: str,
        user_id: str,
        steps: Optional[List[BrowserWorkflowStep]] = None,
        approval_tokens: Optional[Dict[str, str]] = None,
        agent_plan_id: Optional[str] = None,
        scheduled_run_id: Optional[str] = None,
        adaptive: bool = False,
        decider: Optional[Any] = None,
        max_steps: int = 8,
    ) -> BrowserWorkflowExecution:
        wf = self.create_workflow(
            goal=goal,
            user_id=user_id,
            steps=steps,
            agent_plan_id=agent_plan_id,
            scheduled_run_id=scheduled_run_id,
            adaptive=adaptive,
        )
        return await self._run_from_current(
            wf,
            approval_tokens=approval_tokens or {},
            decider=decider,
            max_steps=max_steps,
        )

    async def start_adaptive(
        self,
        goal: str,
        user_id: str,
        approval_tokens: Optional[Dict[str, str]] = None,
        agent_plan_id: Optional[str] = None,
        scheduled_run_id: Optional[str] = None,
        decider: Optional[Any] = None,
        max_steps: int = 8,
    ) -> BrowserWorkflowExecution:
        """Starts a durable V2.0-B adaptive observe->reason->act->verify browser workflow."""
        return await self.start(
            goal=goal,
            user_id=user_id,
            steps=None,
            approval_tokens=approval_tokens,
            agent_plan_id=agent_plan_id,
            scheduled_run_id=scheduled_run_id,
            adaptive=True,
            decider=decider,
            max_steps=max_steps,
        )

    async def resume(
        self,
        workflow_id: str,
        user_id: str,
        approval_tokens: Optional[Dict[str, str]] = None,
        approval_token: Optional[str] = None,
        decider: Optional[Any] = None,
        max_steps: int = 8,
    ) -> BrowserWorkflowExecution:
        wf = self.load_workflow(workflow_id, user_id)
        if not wf:
            raise KeyError(f"Workflow '{workflow_id}' not found.")
        if wf.state in (BrowserWorkflowState.COMPLETED, BrowserWorkflowState.CANCELLED):
            return wf
        if workflow_id in self._in_flight:
            return wf

        self._pause_requested[workflow_id] = False
        self._cancel_requested[workflow_id] = False
        wf.auth_prompt = None

        tokens = dict(approval_tokens or {})
        if approval_token and wf.current_step_index < len(wf.steps):
            tokens[wf.steps[wf.current_step_index].step_id] = approval_token

        # If resuming from AWAITING_APPROVAL and a step had a pending approval_id, allow passing either step_id or approval_id
        if wf.state == BrowserWorkflowState.AWAITING_APPROVAL and wf.pending_approval_id:
            cur_step = wf.steps[wf.current_step_index]
            if cur_step.step_id not in tokens:
                rec = approval_manager.get_approval(wf.pending_approval_id)
                if rec and rec.status.value == "APPROVED":
                    tokens[cur_step.step_id] = wf.pending_approval_id

        return await self._run_from_current(
            wf,
            approval_tokens=tokens,
            decider=decider,
            max_steps=max_steps,
        )

    async def _observe_and_check_auth(self, wf: BrowserWorkflowExecution) -> Optional[Dict[str, str]]:
        obs_res = await self.tools.execute_tool("browser_observe", {}, user_id=wf.owner_user_id)
        if not obs_res.success or not isinstance(obs_res.output, dict):
            return None
        safe_obs = sanitize_untrusted_web_payload(obs_res.output, self.tools.security_engine)
        return detect_auth_or_challenge(safe_obs)

    async def _run_from_current(
        self,
        wf: BrowserWorkflowExecution,
        approval_tokens: Dict[str, str],
        decider: Optional[Any] = None,
        max_steps: int = 8,
    ) -> BrowserWorkflowExecution:
        if wf.workflow_id in self._in_flight or wf.state in (
            BrowserWorkflowState.COMPLETED,
            BrowserWorkflowState.CANCELLED,
        ):
            return wf

        self._in_flight.add(wf.workflow_id)
        wf.state = BrowserWorkflowState.RUNNING
        wf.pending_approval_id = None
        wf.pending_action_preview = None
        wf.recovery_explanation = None
        self._save_checkpoint(wf)

        try:
            # Strict routing: adaptive workflows NEVER fall back silently to the legacy fixed linear runner.
            if wf.mode == "adaptive":
                from app.ai.automation.adaptive_browser_agent import AdaptiveBrowserAgent

                cancel_ev = asyncio.Event()
                pause_ev = asyncio.Event()
                if self._cancel_requested.get(wf.workflow_id):
                    cancel_ev.set()
                if self._pause_requested.get(wf.workflow_id):
                    pause_ev.set()
                self._adaptive_events[wf.workflow_id] = (cancel_ev, pause_ev)
                try:
                    agent = AdaptiveBrowserAgent(
                        tool_registry=self.tools,
                        decider=decider,
                        max_steps=max_steps,
                        on_checkpoint=self._save_checkpoint,
                    )
                    return await agent.run(
                        wf,
                        approval_tokens=approval_tokens,
                        cancel_event=cancel_ev,
                        pause_event=pause_ev,
                    )
                finally:
                    self._adaptive_events.pop(wf.workflow_id, None)

            return await self._execute_loop(wf, approval_tokens)
        finally:
            self._in_flight.discard(wf.workflow_id)

    async def _execute_loop(
        self,
        wf: BrowserWorkflowExecution,
        approval_tokens: Dict[str, str],
    ) -> BrowserWorkflowExecution:

        while wf.current_step_index < len(wf.steps):
            if self._cancel_requested.get(wf.workflow_id):
                wf.state = BrowserWorkflowState.CANCELLED
                wf.recovery_explanation = "Workflow cancelled by user."
                self._save_checkpoint(wf)
                return wf

            if self._pause_requested.get(wf.workflow_id):
                wf.state = BrowserWorkflowState.PAUSED
                self._save_checkpoint(wf)
                return wf

            step = wf.steps[wf.current_step_index]
            if step.status == "completed":
                wf.current_step_index += 1
                continue

            # Determine if step requires explicit ServerApprovalManager authorization
            perm_level, _ = self.tools.determine_action_permission(step.tool_name, step.arguments)
            requires_approval = step.consequential or perm_level in (
                ToolPermissionLevel.SENSITIVE,
                ToolPermissionLevel.RESTRICTED,
            )
            step_token = approval_tokens.get(step.step_id) or step.approval_id

            if requires_approval and not step_token:
                pending = approval_manager.create_pending_approval(
                    tool_name=step.tool_name,
                    arguments=step.arguments,
                    action_description=f"[{wf.workflow_id}:{step.step_id}] {step.preview}",
                    user_id=wf.owner_user_id,
                )
                step.status = "blocked"
                step.approval_id = pending.approval_id
                wf.state = BrowserWorkflowState.AWAITING_APPROVAL
                wf.pending_approval_id = pending.approval_id
                wf.pending_action_preview = step.preview
                self._save_checkpoint(wf)
                return wf

            # If a step had an approval_id created earlier, ensure it is approved before executing
            if requires_approval and step_token:
                ok_pre, msg_pre = approval_manager.verify_approval(
                    approval_token=step_token,
                    tool_name=step.tool_name,
                    arguments=step.arguments,
                    user_id=wf.owner_user_id,
                )
                if not ok_pre:
                    step.status = "blocked"
                    wf.state = BrowserWorkflowState.AWAITING_APPROVAL
                    wf.pending_approval_id = step_token
                    wf.pending_action_preview = step.preview
                    wf.recovery_explanation = f"Approval required or invalid for step '{step.step_id}': {msg_pre}"
                    self._save_checkpoint(wf)
                    return wf

            # Execute step (retry ONLY idempotent operations on transient failure; never retry consequential/uncertain steps)
            max_attempts = (1 + self.max_idempotent_retries) if step.idempotent else 1
            last_res = None
            while step.attempts < max_attempts:
                step.attempts += 1
                last_res = await self.tools.execute_tool(
                    name=step.tool_name,
                    arguments=step.arguments,
                    approval_token=step_token if requires_approval else None,
                    user_id=wf.owner_user_id,
                )
                if last_res.success:
                    break
                # Do not retry security/approval/validation rejections
                err_low = (last_res.error or "").lower()
                if any(k in err_low for k in ("security", "permission", "approval", "validation")):
                    break

            if not last_res or not last_res.success:
                step.status = "failed"
                step.error = (last_res.error if last_res else "Unknown execution failure")
                wf.state = BrowserWorkflowState.FAILED
                if not step.idempotent:
                    wf.recovery_explanation = (
                        f"Non-idempotent step '{step.step_id}' ({step.tool_name}) failed or has uncertain completion "
                        f"({step.error}). Automatic retry was blocked to prevent duplicate side effects."
                    )
                else:
                    wf.recovery_explanation = (
                        f"Idempotent step '{step.step_id}' ({step.tool_name}) failed after {step.attempts} attempt(s): "
                        f"{step.error}. Verify target URL/browser state before resuming."
                    )
                self._save_checkpoint(wf)
                return wf

            # Step succeeded
            step.status = "completed"
            step.approval_id = None
            if isinstance(last_res.output, dict):
                step.result = (
                    sanitize_untrusted_web_payload(last_res.output, self.tools.security_engine)
                    if (last_res.output.get("untrusted_web_content") or step.tool_name in {"browser_observe", "browser_extract"})
                    else last_res.output
                )
                if step.tool_name in {"browser_observe", "browser_extract"}:
                    wf.extracted_results.append(step.result)
            else:
                step.result = {"value": last_res.output}

            # Post-action observation & login/challenge detection
            if step.observe_after:
                auth_issue = await self._observe_and_check_auth(wf)
                if auth_issue:
                    wf.current_step_index += 1
                    wf.state = BrowserWorkflowState.AWAITING_AUTH
                    wf.auth_prompt = auth_issue["message"]
                    wf.recovery_explanation = auth_issue["message"]
                    self._save_checkpoint(wf)
                    return wf

            wf.current_step_index += 1
            self._save_checkpoint(wf)

        wf.state = BrowserWorkflowState.COMPLETED
        self._save_checkpoint(wf)
        return wf
