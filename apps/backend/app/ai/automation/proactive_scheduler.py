"""Durable Proactive Scheduler Service (V2.5.2).

Discovers due schedules in UTC, applies missed-run and overlap policies,
advances next_run_at_utc transactionally, atomically claims pending runs,
and recovers stale CLAIMED records without blindly retrying unknown external work.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
import threading
from typing import Callable, List, Optional
import uuid

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
import structlog

from app.ai.automation.recurrence import RecurrenceError, compute_next_run_utc
from app.ai.automation.browser_workflow import BrowserWorkflowState
from app.ai.automation.schedule_notifications import publish_schedule_event
from app.database.models.schedule_model import (
    MissedRunPolicy,
    OverlapPolicy,
    ScheduleStatus,
    ScheduleType,
    ScheduledRunStatus,
    ScheduledTaskModel,
    ScheduledTaskRunModel,
)
from app.database.session import SessionLocal

logger = structlog.get_logger("proactive_scheduler")


def _as_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


class ProactiveSchedulerService:
    """Application-scoped durable scheduler polling and atomic run-claiming engine."""

    _instance: Optional["ProactiveSchedulerService"] = None
    _instance_lock = threading.Lock()

    @classmethod
    def get_instance(cls) -> "ProactiveSchedulerService":
        if cls._instance is None:
            with cls._instance_lock:
                if cls._instance is None:
                    cls._instance = cls()
        return cls._instance

    @classmethod
    def reset_instance(cls) -> None:
        with cls._instance_lock:
            cls._instance = None

    def __init__(
        self,
        session_factory: Optional[async_sessionmaker[AsyncSession]] = None,
        *,
        worker_id: Optional[str] = None,
        poll_interval_seconds: float = 15.0,
        missed_grace_seconds: float = 60.0,
        stale_claim_timeout_seconds: float = 300.0,
        now_fn: Optional[Callable[[], datetime]] = None,
        agent_engine_factory: Optional[Callable[[], object]] = None,
    ) -> None:
        self._session_factory = session_factory or SessionLocal
        self.worker_id = worker_id or f"sched-worker-{uuid.uuid4().hex[:8]}"
        self.poll_interval_seconds = poll_interval_seconds
        self.missed_grace_seconds = missed_grace_seconds
        self.stale_claim_timeout_seconds = stale_claim_timeout_seconds
        self._now_fn = now_fn or (lambda: datetime.now(timezone.utc))
        self._agent_engine_factory = agent_engine_factory

        self._running = False
        self._task: Optional[asyncio.Task] = None
        self._lifecycle_lock = asyncio.Lock()

    @property
    def is_running(self) -> bool:
        return self._running and self._task is not None and not self._task.done()

    async def start(self) -> None:
        """Starts the background polling loop idempotently without blocking FastAPI startup."""
        async with self._lifecycle_lock:
            if self.is_running:
                return
            self._running = True
            self._task = asyncio.create_task(self._poll_loop(), name="nova-proactive-scheduler")
            logger.info(
                "proactive_scheduler_started",
                worker_id=self.worker_id,
                poll_interval_seconds=self.poll_interval_seconds,
            )

    async def stop(self) -> None:
        """Gracefully stops the background polling loop."""
        async with self._lifecycle_lock:
            self._running = False
            task = self._task
            self._task = None
            if task is not None and not task.done():
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
            logger.info("proactive_scheduler_stopped", worker_id=self.worker_id)

    async def _poll_loop(self) -> None:
        try:
            await self.recover_stale_claims()
            await self.recover_interrupted_runs()
        except OperationalError as exc:
            logger.warning("proactive_scheduler_recovery_skipped", error=str(exc))
        except Exception as exc:
            logger.error("proactive_scheduler_recovery_failed", error=str(exc))

        while self._running:
            try:
                await self.reconcile_active_runs()
                result = await self.poll_and_claim_once()
                if result["claimed"]:
                    await self.dispatch_claimed_runs(run_ids=result["claimed"])
            except OperationalError as exc:
                logger.warning("proactive_scheduler_poll_db_unavailable", error=str(exc))
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.error("proactive_scheduler_poll_error", error=str(exc))

            if not self._running:
                break
            await asyncio.sleep(self.poll_interval_seconds)

    async def poll_and_claim_once(self) -> dict:
        """Runs one discovery + claiming cycle (used by poll loop and focused tests)."""
        created_runs = await self.discover_due_schedules()
        claimed_runs = await self.claim_pending_runs()
        return {"created": created_runs, "claimed": claimed_runs}

    def _compute_advanced_next_run(
        self,
        schedule: ScheduledTaskModel,
        after_utc: datetime,
    ) -> tuple[Optional[datetime], str]:
        if schedule.schedule_type == ScheduleType.ONCE.value:
            return None, ScheduleStatus.COMPLETED.value
        try:
            nxt = compute_next_run_utc(
                schedule.schedule_type,
                schedule.schedule_expr,
                schedule.timezone,
                after_utc=after_utc,
            )
            return nxt, schedule.status
        except RecurrenceError as exc:
            logger.error(
                "schedule_recurrence_error",
                schedule_id=schedule.id,
                error=str(exc),
            )
            return None, ScheduleStatus.PAUSED.value

    async def discover_due_schedules(self) -> List[str]:
        """Discovers due ACTIVE schedules, creates durable runs, and advances next_run_at_utc atomically."""
        now_utc = _as_utc(self._now_fn())
        created_ids: List[str] = []

        async with self._session_factory() as session:
            stmt = (
                select(ScheduledTaskModel)
                .where(
                    ScheduledTaskModel.status == ScheduleStatus.ACTIVE.value,
                    ScheduledTaskModel.next_run_at_utc.is_not(None),
                    ScheduledTaskModel.next_run_at_utc <= now_utc,
                )
                .order_by(ScheduledTaskModel.next_run_at_utc.asc())
            )
            due_schedules = (await session.execute(stmt)).scalars().all()

            for sched in due_schedules:
                due_at = _as_utc(sched.next_run_at_utc)
                is_missed = (now_utc - due_at) > timedelta(seconds=self.missed_grace_seconds)

                # Compute next future run strictly after now_utc if missed, or after due_at if on time
                ref_after = now_utc if is_missed else due_at
                next_run, next_status = self._compute_advanced_next_run(sched, ref_after)

                # Atomically advance next_run_at_utc only if unchanged since read (prevents duplicate discovery)
                adv_stmt = (
                    update(ScheduledTaskModel)
                    .where(
                        ScheduledTaskModel.id == sched.id,
                        ScheduledTaskModel.status == ScheduleStatus.ACTIVE.value,
                        ScheduledTaskModel.next_run_at_utc == sched.next_run_at_utc,
                    )
                    .values(
                        next_run_at_utc=next_run,
                        status=next_status,
                        last_run_at_utc=now_utc,
                        updated_at=now_utc,
                    )
                )
                adv_res = await session.execute(adv_stmt)
                if adv_res.rowcount == 0:
                    continue

                run_status = ScheduledRunStatus.PENDING.value
                error_summary: Optional[str] = None
                slot_for_key = due_at

                if is_missed:
                    policy = sched.missed_run_policy
                    if policy == MissedRunPolicy.SKIP.value:
                        run_status = ScheduledRunStatus.SKIPPED.value
                        error_summary = "Missed scheduled window (missed_run_policy=SKIP)."
                    elif policy == MissedRunPolicy.FAIL.value:
                        run_status = ScheduledRunStatus.FAILED.value
                        error_summary = "Missed scheduled window (missed_run_policy=FAIL)."
                    elif policy == MissedRunPolicy.RUN_ONCE_CATCHUP.value:
                        run_status = ScheduledRunStatus.PENDING.value
                        error_summary = "Coalesced missed occurrence (missed_run_policy=RUN_ONCE_CATCHUP)."

                # Apply overlap policy if a run is currently active and this run would otherwise be PENDING
                if run_status == ScheduledRunStatus.PENDING.value and sched.active_run_id is not None:
                    overlap = sched.overlap_policy
                    if overlap == OverlapPolicy.SKIP_IF_RUNNING.value:
                        run_status = ScheduledRunStatus.SKIPPED.value
                        error_summary = "Skipped because another run is active (overlap_policy=SKIP_IF_RUNNING)."
                    elif overlap == OverlapPolicy.QUEUE.value:
                        existing_pending = (
                            await session.execute(
                                select(ScheduledTaskRunModel.id).where(
                                    ScheduledTaskRunModel.schedule_id == sched.id,
                                    ScheduledTaskRunModel.status == ScheduledRunStatus.PENDING.value,
                                )
                            )
                        ).scalar_one_or_none()
                        if existing_pending is not None:
                            run_status = ScheduledRunStatus.SKIPPED.value
                            error_summary = "Skipped because one queued run is already pending (overlap_policy=QUEUE)."

                idem_key = f"{sched.id}:{slot_for_key.isoformat()}"
                run = ScheduledTaskRunModel(
                    schedule_id=sched.id,
                    owner_user_id=sched.owner_user_id,
                    idempotency_key=idem_key,
                    scheduled_for_utc=due_at,
                    status=run_status,
                    error_summary=error_summary,
                    finished_at_utc=now_utc if run_status in (ScheduledRunStatus.SKIPPED.value, ScheduledRunStatus.FAILED.value) else None,
                )
                try:
                    async with session.begin_nested():
                        session.add(run)
                        await session.flush()
                    created_ids.append(run.id)
                except IntegrityError:
                    # Deterministic idempotency_key already exists; skip duplicate safely
                    logger.info("duplicate_scheduled_run_prevented", schedule_id=sched.id, idempotency_key=idem_key)

            await session.commit()

        return created_ids

    async def claim_pending_runs(self, limit: int = 20) -> List[str]:
        """Atomically claims PENDING runs, respecting overlap policies."""
        now_utc = _as_utc(self._now_fn())
        claimed_ids: List[str] = []

        async with self._session_factory() as session:
            stmt = (
                select(ScheduledTaskRunModel)
                .where(ScheduledTaskRunModel.status == ScheduledRunStatus.PENDING.value)
                .order_by(ScheduledTaskRunModel.scheduled_for_utc.asc(), ScheduledTaskRunModel.created_at.asc())
                .limit(limit)
            )
            pending_runs = (await session.execute(stmt)).scalars().all()

            for run in pending_runs:
                sched = await session.get(ScheduledTaskModel, run.schedule_id)
                if sched is None or sched.status in (ScheduleStatus.CANCELLED.value, ScheduleStatus.PAUSED.value):
                    continue

                allow_overlap = sched.overlap_policy == OverlapPolicy.ALLOW.value
                if not allow_overlap and sched.active_run_id is not None and sched.active_run_id != run.id:
                    continue

                try:
                    async with session.begin_nested():
                        if not allow_overlap:
                            lock_res = await session.execute(
                                update(ScheduledTaskModel)
                                .where(
                                    ScheduledTaskModel.id == sched.id,
                                    ScheduledTaskModel.active_run_id.is_(None),
                                )
                                .values(active_run_id=run.id, updated_at=now_utc)
                            )
                            if lock_res.rowcount == 0:
                                continue

                        claim_res = await session.execute(
                            update(ScheduledTaskRunModel)
                            .where(
                                ScheduledTaskRunModel.id == run.id,
                                ScheduledTaskRunModel.status == ScheduledRunStatus.PENDING.value,
                            )
                            .values(
                                status=ScheduledRunStatus.CLAIMED.value,
                                claimed_by=self.worker_id,
                                claimed_at_utc=now_utc,
                                attempt=ScheduledTaskRunModel.attempt + 1,
                            )
                        )
                        if claim_res.rowcount == 0:
                            raise IntegrityError("concurrent_claim", None, None)
                    claimed_ids.append(run.id)
                except IntegrityError:
                    # Savepoint rolled back cleanly if another worker claimed the run
                    continue

            await session.commit()

        return claimed_ids

    async def recover_stale_claims(self) -> List[str]:
        """Safely marks stale CLAIMED runs FAILED without blindly retrying unknown external execution."""
        now_utc = _as_utc(self._now_fn())
        cutoff = now_utc - timedelta(seconds=self.stale_claim_timeout_seconds)
        recovered_ids: List[str] = []

        async with self._session_factory() as session:
            stmt = select(ScheduledTaskRunModel).where(
                ScheduledTaskRunModel.status == ScheduledRunStatus.CLAIMED.value,
                ScheduledTaskRunModel.claimed_at_utc.is_not(None),
                ScheduledTaskRunModel.claimed_at_utc < cutoff,
                ScheduledTaskRunModel.workflow_id.is_(None),
                ScheduledTaskRunModel.agent_plan_id.is_(None),
            )
            stale_runs = (await session.execute(stmt)).scalars().all()

            for run in stale_runs:
                upd_run = await session.execute(
                    update(ScheduledTaskRunModel)
                    .where(
                        ScheduledTaskRunModel.id == run.id,
                        ScheduledTaskRunModel.status == ScheduledRunStatus.CLAIMED.value,
                    )
                    .values(
                        status=ScheduledRunStatus.FAILED.value,
                        error_summary=(
                            "Stale CLAIMED run recovered after interruption; external execution "
                            "status unknown, so automatic retry was blocked."
                        ),
                        finished_at_utc=now_utc,
                    )
                )
                if upd_run.rowcount == 0:
                    continue

                await session.execute(
                    update(ScheduledTaskModel)
                    .where(
                        ScheduledTaskModel.id == run.schedule_id,
                        ScheduledTaskModel.active_run_id == run.id,
                    )
                    .values(active_run_id=None, updated_at=now_utc)
                )
                recovered_ids.append(run.id)
                logger.warning(
                    "stale_claimed_run_recovered",
                    run_id=run.id,
                    schedule_id=run.schedule_id,
                    previous_worker=run.claimed_by,
                )

            await session.commit()

        return recovered_ids

    # =========================================================================
    # V2.5.3: Scheduled Agent & Browser Workflow Dispatch + Lifecycle Sync
    # =========================================================================
    def _get_agent_engine(self):
        if self._agent_engine_factory is not None:
            return self._agent_engine_factory()
        from app.intelligence.agent_execution_engine import AgentExecutionEngine

        return AgentExecutionEngine()

    def _apply_report_to_run(
        self,
        run: ScheduledTaskRunModel,
        sched: Optional[ScheduledTaskModel],
        report: object,
        now_utc: datetime,
    ) -> None:
        wf_id = getattr(report, "workflow_id", None)
        wf_state = getattr(report, "workflow_state", None)
        rep_status = str(getattr(report, "status", "") or "")
        verified = bool(getattr(report, "verified", False))

        if wf_id and not run.workflow_id:
            run.workflow_id = wf_id
        plan_id = getattr(report, "plan_id", None)
        if plan_id and not run.agent_plan_id:
            run.agent_plan_id = plan_id

        if wf_state == BrowserWorkflowState.AWAITING_APPROVAL.value or rep_status == "NEEDS_APPROVAL":
            run.status = ScheduledRunStatus.AWAITING_APPROVAL.value
            pending = getattr(report, "pending_approvals", None) or []
            appr_ids = getattr(report, "approval_ids", None) or []
            run.approval_id = (
                pending[0].get("approval_id")
                if pending and isinstance(pending[0], dict)
                else (appr_ids[0] if appr_ids else None)
            )
            return

        if wf_state == BrowserWorkflowState.AWAITING_AUTH.value or rep_status == "AWAITING_AUTH":
            run.status = ScheduledRunStatus.AWAITING_AUTH.value
            run.approval_id = None
            return

        if wf_state == BrowserWorkflowState.PAUSED.value or rep_status == "PAUSED":
            run.status = ScheduledRunStatus.RUNNING.value
            return

        if wf_state == BrowserWorkflowState.CANCELLED.value or rep_status == "CANCELLED":
            run.status = ScheduledRunStatus.CANCELLED.value
            run.error_summary = getattr(report, "verification_summary", None) or "Cancelled."
            run.finished_at_utc = now_utc
            if sched is not None and sched.active_run_id == run.id:
                sched.active_run_id = None
                sched.updated_at = now_utc
            return

        if rep_status == "SUCCEEDED" and verified:
            run.status = ScheduledRunStatus.COMPLETED.value
            run.approval_id = None
            run.error_summary = None
            run.finished_at_utc = now_utc
            if sched is not None and sched.active_run_id == run.id:
                sched.active_run_id = None
                sched.updated_at = now_utc
            return

        run.status = ScheduledRunStatus.FAILED.value
        run.error_summary = (
            getattr(report, "final_output", None)
            or getattr(report, "verification_summary", None)
            or "Scheduled execution failed."
        )
        run.finished_at_utc = now_utc
        if sched is not None and sched.active_run_id == run.id:
            sched.active_run_id = None
            sched.updated_at = now_utc

    async def dispatch_run(self, run_id: str) -> Optional[str]:
        """Dispatches a single CLAIMED run through AgentExecutionEngine & shared BrowserWorkflowExecutor."""
        now_utc = _as_utc(self._now_fn())
        engine = self._get_agent_engine()

        # Phase 1: Atomically transition CLAIMED -> RUNNING and pre-associate plan_id + workflow_id
        async with self._session_factory() as session:
            run = await session.get(ScheduledTaskRunModel, run_id)
            if run is None or run.status != ScheduledRunStatus.CLAIMED.value:
                return None

            sched = await session.get(ScheduledTaskModel, run.schedule_id)
            if sched is None or sched.owner_user_id != run.owner_user_id:
                run.status = ScheduledRunStatus.FAILED.value
                run.error_summary = "Security error: schedule owner mismatch or missing schedule."
                run.finished_at_utc = now_utc
                await session.commit()
                return run.status

            if sched.status in (ScheduleStatus.CANCELLED.value, ScheduleStatus.PAUSED.value):
                run.status = ScheduledRunStatus.CANCELLED.value
                run.error_summary = f"Schedule is {sched.status}; dispatch aborted."
                run.finished_at_utc = now_utc
                if sched.active_run_id == run.id:
                    sched.active_run_id = None
                    sched.updated_at = now_utc
                await session.commit()
                return run.status

            # Prevent duplicate dispatch if already associated
            if run.workflow_id or run.agent_plan_id:
                return run.status

            owner_user_id = sched.owner_user_id
            analysis = engine.understand_task(sched.goal)
            plan = engine.create_plan(sched.goal, analysis)

            # Step 1: Atomically claim CLAIMED -> RUNNING and persist agent_plan_id BEFORE workflow creation
            upd = await session.execute(
                update(ScheduledTaskRunModel)
                .where(
                    ScheduledTaskRunModel.id == run_id,
                    ScheduledTaskRunModel.status == ScheduledRunStatus.CLAIMED.value,
                    ScheduledTaskRunModel.agent_plan_id.is_(None),
                    ScheduledTaskRunModel.workflow_id.is_(None),
                )
                .values(
                    status=ScheduledRunStatus.RUNNING.value,
                    agent_plan_id=plan.plan_id,
                    started_at_utc=now_utc,
                )
            )
            if upd.rowcount == 0:
                await session.rollback()
                return None
            await session.commit()

        await publish_schedule_event(
            owner_user_id,
            "schedule.run_started",
            schedule_id=sched.id,
            run_id=run_id,
            agent_plan_id=plan.plan_id,
            status=ScheduledRunStatus.RUNNING.value,
            message=f"Scheduled run '{sched.name}' started.",
        )

        # Step 2: Reconcile or create BrowserWorkflowExecution with scheduled_run_id and persist workflow_id BEFORE execution
        from app.intelligence.agent_execution_engine import TaskIntent

        if plan.intent == TaskIntent.BROWSER_WORKFLOW:
            executor = engine._get_browser_workflow_executor()
            existing_wf = executor.get_workflow_by_scheduled_run(run_id, owner_user_id)
            if existing_wf is None:
                existing_wf = executor.get_workflow_by_agent_plan(plan.plan_id, owner_user_id)
            if existing_wf is None:
                existing_wf = executor.create_workflow(
                    goal=plan.user_goal,
                    user_id=owner_user_id,
                    agent_plan_id=plan.plan_id,
                    scheduled_run_id=run_id,
                )
            async with self._session_factory() as session:
                await session.execute(
                    update(ScheduledTaskRunModel)
                    .where(ScheduledTaskRunModel.id == run_id)
                    .values(workflow_id=existing_wf.workflow_id)
                )
                await session.commit()

        # Phase 2: Execute plan with persisted owner_user_id
        try:
            report = await engine.execute_plan(plan, user_id=owner_user_id)
        except Exception as exc:
            async with self._session_factory() as session:
                run = await session.get(ScheduledTaskRunModel, run_id)
                if run is not None:
                    sched = await session.get(ScheduledTaskModel, run.schedule_id)
                    run.status = ScheduledRunStatus.FAILED.value
                    run.error_summary = f"Execution exception: {exc}"
                    run.finished_at_utc = _as_utc(self._now_fn())
                    if sched is not None and sched.active_run_id == run.id:
                        sched.active_run_id = None
                    await session.commit()
            return ScheduledRunStatus.FAILED.value

        # Phase 3: Synchronize run status with actual agent/browser workflow state
        async with self._session_factory() as session:
            run = await session.get(ScheduledTaskRunModel, run_id)
            if run is None:
                return None
            sched = await session.get(ScheduledTaskModel, run.schedule_id)
            self._apply_report_to_run(run, sched, report, _as_utc(self._now_fn()))
            await session.commit()
            final_status = run.status
            final_wf_id = run.workflow_id
            final_plan_id = run.agent_plan_id
            final_appr_id = run.approval_id
            final_uid = run.owner_user_id
            final_sched_id = run.schedule_id
            final_err = run.error_summary

        await self._emit_run_status_event(
            user_id=final_uid,
            schedule_id=final_sched_id,
            run_id=run_id,
            status=final_status,
            workflow_id=final_wf_id,
            agent_plan_id=final_plan_id,
            approval_id=final_appr_id,
            error_summary=final_err,
        )
        return final_status

    async def _emit_run_status_event(
        self,
        *,
        user_id: str,
        schedule_id: str,
        run_id: str,
        status: str,
        workflow_id: Optional[str] = None,
        agent_plan_id: Optional[str] = None,
        approval_id: Optional[str] = None,
        error_summary: Optional[str] = None,
    ) -> None:
        event_map = {
            ScheduledRunStatus.AWAITING_APPROVAL.value: ("schedule.approval_required", "Approval required before continuing browser action."),
            ScheduledRunStatus.AWAITING_AUTH.value: ("schedule.auth_required", "Authentication required in Chrome to continue."),
            ScheduledRunStatus.COMPLETED.value: ("schedule.run_completed", "Scheduled run completed."),
            ScheduledRunStatus.FAILED.value: ("schedule.run_failed", error_summary or "Scheduled run failed."),
            ScheduledRunStatus.CANCELLED.value: ("schedule.run_cancelled", error_summary or "Scheduled run cancelled."),
            ScheduledRunStatus.RUNNING.value: ("schedule.workflow_paused", "Workflow paused."),
        }
        ev_type, msg = event_map.get(status, ("schedule.run_updated", f"Scheduled run state: {status}"))
        await publish_schedule_event(
            user_id,
            ev_type,
            schedule_id=schedule_id,
            run_id=run_id,
            workflow_id=workflow_id,
            agent_plan_id=agent_plan_id,
            approval_id=approval_id,
            status=status,
            message=msg,
        )

    async def dispatch_claimed_runs(self, run_ids: Optional[List[str]] = None, limit: int = 20) -> List[str]:
        """Dispatches CLAIMED runs through AgentExecutionEngine."""
        if run_ids is None:
            async with self._session_factory() as session:
                stmt = (
                    select(ScheduledTaskRunModel.id)
                    .where(ScheduledTaskRunModel.status == ScheduledRunStatus.CLAIMED.value)
                    .order_by(ScheduledTaskRunModel.scheduled_for_utc.asc())
                    .limit(limit)
                )
                run_ids = list((await session.execute(stmt)).scalars().all())

        dispatched: List[str] = []
        for rid in run_ids:
            status_after = await self.dispatch_run(rid)
            if status_after is not None:
                dispatched.append(rid)
        return dispatched

    async def resume_scheduled_run(
        self,
        run_id: str,
        user_id: str,
        approval_token: Optional[str] = None,
    ) -> ScheduledTaskRunModel:
        """Resumes a paused/awaiting scheduled run with strict owner enforcement."""
        if not user_id or not str(user_id).strip():
            raise PermissionError("Authenticated user_id is required.")

        async with self._session_factory() as session:
            run = await session.get(ScheduledTaskRunModel, run_id)
            if run is None:
                raise KeyError(f"Scheduled run '{run_id}' not found.")
            if run.owner_user_id != user_id:
                raise PermissionError("Access denied: scheduled run belongs to another user.")
            target_id = run.workflow_id or run.agent_plan_id
            if not target_id:
                raise KeyError(f"Scheduled run '{run_id}' has no associated workflow or plan.")

        engine = self._get_agent_engine()
        report = await engine.resume_browser_task(
            target_id,
            user_id=str(user_id),
            approval_token=approval_token,
        )

        async with self._session_factory() as session:
            run = await session.get(ScheduledTaskRunModel, run_id)
            sched = await session.get(ScheduledTaskModel, run.schedule_id)
            self._apply_report_to_run(run, sched, report, _as_utc(self._now_fn()))
            await session.commit()
            await session.refresh(run)
            return run

    async def cancel_scheduled_run(self, run_id: str, user_id: str) -> ScheduledTaskRunModel:
        """Cancels a scheduled run and propagates cancellation to its agent/browser workflow."""
        if not user_id or not str(user_id).strip():
            raise PermissionError("Authenticated user_id is required.")

        async with self._session_factory() as session:
            run = await session.get(ScheduledTaskRunModel, run_id)
            if run is None:
                raise KeyError(f"Scheduled run '{run_id}' not found.")
            if run.owner_user_id != user_id:
                raise PermissionError("Access denied: scheduled run belongs to another user.")
            target_id = run.workflow_id or run.agent_plan_id

        report = None
        if target_id:
            engine = self._get_agent_engine()
            try:
                report = engine.cancel_browser_task(target_id, user_id=str(user_id))
            except KeyError:
                report = None

        now_utc = _as_utc(self._now_fn())
        async with self._session_factory() as session:
            run = await session.get(ScheduledTaskRunModel, run_id)
            sched = await session.get(ScheduledTaskModel, run.schedule_id)
            if report is not None:
                self._apply_report_to_run(run, sched, report, now_utc)
            else:
                run.status = ScheduledRunStatus.CANCELLED.value
                run.error_summary = "Cancelled by user."
                run.finished_at_utc = now_utc
                if sched is not None and sched.active_run_id == run.id:
                    sched.active_run_id = None
                    sched.updated_at = now_utc
            await session.commit()
            await session.refresh(run)
            return run

    async def reconcile_active_runs(self) -> List[str]:
        """Synchronizes AWAITING_APPROVAL / AWAITING_AUTH runs with their underlying workflow state."""
        reconciled: List[str] = []
        engine = self._get_agent_engine()
        now_utc = _as_utc(self._now_fn())

        async with self._session_factory() as session:
            stmt = select(ScheduledTaskRunModel).where(
                ScheduledTaskRunModel.status.in_(
                    [
                        ScheduledRunStatus.AWAITING_APPROVAL.value,
                        ScheduledRunStatus.AWAITING_AUTH.value,
                    ]
                )
            )
            active_runs = (await session.execute(stmt)).scalars().all()
            for run in active_runs:
                target_id = run.workflow_id or run.agent_plan_id
                if not target_id:
                    continue
                try:
                    report = engine.get_browser_task_status(target_id, user_id=run.owner_user_id)
                except (KeyError, PermissionError):
                    continue
                prev_status = run.status
                sched = await session.get(ScheduledTaskModel, run.schedule_id)
                self._apply_report_to_run(run, sched, report, now_utc)
                if run.status != prev_status:
                    reconciled.append(run.id)
            await session.commit()

        return reconciled

    async def recover_interrupted_runs(self) -> List[str]:
        """On startup, reconciles CLAIMED/RUNNING/AWAITING runs against durable checkpoints safely."""
        recovered: List[str] = []
        engine = self._get_agent_engine()
        executor = engine._get_browser_workflow_executor()
        now_utc = _as_utc(self._now_fn())

        async with self._session_factory() as session:
            stmt = select(ScheduledTaskRunModel).where(
                ScheduledTaskRunModel.status.in_(
                    [
                        ScheduledRunStatus.CLAIMED.value,
                        ScheduledRunStatus.RUNNING.value,
                        ScheduledRunStatus.AWAITING_APPROVAL.value,
                        ScheduledRunStatus.AWAITING_AUTH.value,
                    ]
                )
            )
            runs = (await session.execute(stmt)).scalars().all()

            for run in runs:
                sched = await session.get(ScheduledTaskModel, run.schedule_id)
                wf = None
                if run.workflow_id:
                    try:
                        wf = executor.load_workflow(run.workflow_id, run.owner_user_id)
                    except PermissionError:
                        wf = None
                if wf is None and run.agent_plan_id:
                    wf = executor.get_workflow_by_agent_plan(run.agent_plan_id, run.owner_user_id)
                if wf is None:
                    wf = executor.get_workflow_by_scheduled_run(run.id, run.owner_user_id)

                if wf is not None:
                    # Backfill missing DB correlation IDs (Scenario C)
                    if not run.workflow_id:
                        run.workflow_id = wf.workflow_id
                    if not run.agent_plan_id and wf.agent_plan_id:
                        run.agent_plan_id = wf.agent_plan_id

                    # Scenario E: Already terminal or awaiting user input
                    if wf.state in (
                        BrowserWorkflowState.COMPLETED,
                        BrowserWorkflowState.FAILED,
                        BrowserWorkflowState.CANCELLED,
                        BrowserWorkflowState.AWAITING_APPROVAL,
                        BrowserWorkflowState.AWAITING_AUTH,
                    ):
                        report = engine._build_browser_report(
                            plan_id=wf.agent_plan_id or run.agent_plan_id or wf.workflow_id,
                            user_goal=wf.goal,
                            wf=wf,
                            elapsed=0.0,
                        )
                        self._apply_report_to_run(run, sched, report, now_utc)
                        recovered.append(run.id)
                        continue

                    # Scenario C/E: Workflow created (PENDING, 0 attempts) or interrupted RUNNING (normalized to PAUSED)
                    if wf.current_step_index < len(wf.steps):
                        cur_step = wf.steps[wf.current_step_index]
                        safe_pending = wf.state == BrowserWorkflowState.PENDING and cur_step.attempts == 0
                        safe_paused = wf.state == BrowserWorkflowState.PAUSED and cur_step.idempotent and not cur_step.consequential
                        if safe_pending or safe_paused:
                            resumed_report = await engine.resume_browser_task(
                                wf.workflow_id,
                                user_id=run.owner_user_id,
                            )
                            self._apply_report_to_run(run, sched, resumed_report, _as_utc(self._now_fn()))
                            recovered.append(run.id)
                            continue

                        # Non-idempotent or consequential step interrupted: fail closed without blind retry
                        run.status = ScheduledRunStatus.FAILED.value
                        run.error_summary = (
                            f"Interrupted during non-idempotent/consequential step '{cur_step.step_id}' "
                            f"({cur_step.tool_name}); automatic retry blocked."
                        )
                        run.finished_at_utc = now_utc
                        if sched is not None and sched.active_run_id == run.id:
                            sched.active_run_id = None
                            sched.updated_at = now_utc
                        recovered.append(run.id)
                        continue

                # Scenarios A & B: CLAIMED or RUNNING with no recoverable workflow checkpoint
                if run.status in (ScheduledRunStatus.CLAIMED.value, ScheduledRunStatus.RUNNING.value):
                    run.status = ScheduledRunStatus.FAILED.value
                    run.error_summary = (
                        "Interrupted before workflow checkpoint creation; automatic retry blocked."
                        if run.agent_plan_id
                        else "Interrupted scheduled run recovered without blind retry; external execution status unknown."
                    )
                    run.finished_at_utc = now_utc
                    if sched is not None and sched.active_run_id == run.id:
                        sched.active_run_id = None
                        sched.updated_at = now_utc
                    recovered.append(run.id)

            await session.commit()

        return recovered
