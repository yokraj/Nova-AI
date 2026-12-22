"""Create scheduled_tasks and scheduled_task_runs tables for V2.5.1

Revision ID: 0006_create_scheduled_tasks_and_runs_tables
Revises: 0005_baseline_61_table_schema
Create Date: 2026-12-22 17:50:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "0006_create_scheduled_tasks_and_runs_tables"
down_revision: Union[str, Sequence[str], None] = "0005_baseline_61_table_schema"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Create persistent schedule and run tracking tables."""
    op.create_table(
        "scheduled_tasks",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("owner_user_id", sa.String(length=128), nullable=False),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("goal", sa.Text(), nullable=False),
        sa.Column("schedule_type", sa.String(length=20), nullable=False),
        sa.Column("schedule_expr", sa.String(length=128), nullable=True),
        sa.Column("timezone", sa.String(length=64), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False),
        sa.Column("missed_run_policy", sa.String(length=24), nullable=False),
        sa.Column("overlap_policy", sa.String(length=24), nullable=False),
        sa.Column("max_retries", sa.Integer(), nullable=False),
        sa.Column("next_run_at_utc", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_run_at_utc", sa.DateTime(timezone=True), nullable=True),
        sa.Column("active_run_id", sa.String(length=36), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    with op.batch_alter_table("scheduled_tasks", schema=None) as batch_op:
        batch_op.create_index("ix_scheduled_tasks_owner_user_id", ["owner_user_id"], unique=False)
        batch_op.create_index("ix_scheduled_tasks_status", ["status"], unique=False)
        batch_op.create_index("ix_scheduled_tasks_next_run_at_utc", ["next_run_at_utc"], unique=False)
        batch_op.create_index(
            "ix_scheduled_tasks_owner_status", ["owner_user_id", "status"], unique=False
        )
        batch_op.create_index(
            "ix_scheduled_tasks_due", ["status", "next_run_at_utc"], unique=False
        )

    op.create_table(
        "scheduled_task_runs",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("schedule_id", sa.String(length=36), nullable=False),
        sa.Column("owner_user_id", sa.String(length=128), nullable=False),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column("scheduled_for_utc", sa.DateTime(timezone=True), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False),
        sa.Column("claimed_by", sa.String(length=64), nullable=True),
        sa.Column("claimed_at_utc", sa.DateTime(timezone=True), nullable=True),
        sa.Column("agent_plan_id", sa.String(length=64), nullable=True),
        sa.Column("workflow_id", sa.String(length=64), nullable=True),
        sa.Column("approval_id", sa.String(length=64), nullable=True),
        sa.Column("attempt", sa.Integer(), nullable=False),
        sa.Column("error_summary", sa.Text(), nullable=True),
        sa.Column("started_at_utc", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at_utc", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["schedule_id"], ["scheduled_tasks.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("idempotency_key", name="uq_scheduled_task_runs_idempotency_key"),
    )
    with op.batch_alter_table("scheduled_task_runs", schema=None) as batch_op:
        batch_op.create_index("ix_scheduled_task_runs_schedule_id", ["schedule_id"], unique=False)
        batch_op.create_index("ix_scheduled_task_runs_owner_user_id", ["owner_user_id"], unique=False)
        batch_op.create_index("ix_scheduled_task_runs_status", ["status"], unique=False)
        batch_op.create_index("ix_scheduled_task_runs_workflow_id", ["workflow_id"], unique=False)
        batch_op.create_index(
            "ix_scheduled_task_runs_schedule_created",
            ["schedule_id", "created_at"],
            unique=False,
        )


def downgrade() -> None:
    """Drop scheduled_task_runs and scheduled_tasks tables."""
    op.drop_table("scheduled_task_runs")
    op.drop_table("scheduled_tasks")
