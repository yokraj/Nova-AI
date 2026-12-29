"""Create persistent memory_vectors table for float32 local embeddings.

Revision ID: 0007_create_memory_vectors_table
Revises: 0006_create_scheduled_tasks_and_runs_tables
Create Date: 2026-12-29
"""

from alembic import op
import sqlalchemy as sa


revision = "0007_create_memory_vectors_table"
down_revision = "0006_create_scheduled_tasks_and_runs_tables"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not inspector.has_table("memory_vectors"):
        op.create_table(
            "memory_vectors",
            sa.Column("memory_id", sa.String(length=100), primary_key=True),
            sa.Column("user_id", sa.String(length=100), nullable=False),
            sa.Column("workspace", sa.String(length=100), nullable=False, server_default="Nova"),
            sa.Column("project", sa.String(length=100), nullable=True),
            sa.Column("model_name", sa.String(length=100), nullable=False),
            sa.Column("dimensions", sa.Integer(), nullable=False),
            sa.Column("vector_blob", sa.LargeBinary(), nullable=False),
            sa.Column("is_archived", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("content_hash", sa.String(length=64), nullable=True),
            sa.Column("created_at", sa.String(length=64), nullable=False),
            sa.Column("updated_at", sa.String(length=64), nullable=False),
        )
    existing_indexes = {idx["name"] for idx in inspector.get_indexes("memory_vectors")}
    if "ix_memory_vectors_user_id" not in existing_indexes:
        op.create_index("ix_memory_vectors_user_id", "memory_vectors", ["user_id"])
    if "ix_memory_vectors_user_workspace" not in existing_indexes:
        op.create_index("ix_memory_vectors_user_workspace", "memory_vectors", ["user_id", "workspace"])
    if "ix_memory_vectors_model" not in existing_indexes:
        op.create_index("ix_memory_vectors_model", "memory_vectors", ["model_name", "dimensions"])


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if inspector.has_table("memory_vectors"):
        existing_indexes = {idx["name"] for idx in inspector.get_indexes("memory_vectors")}
        if "ix_memory_vectors_model" in existing_indexes:
            op.drop_index("ix_memory_vectors_model", table_name="memory_vectors")
        if "ix_memory_vectors_user_workspace" in existing_indexes:
            op.drop_index("ix_memory_vectors_user_workspace", table_name="memory_vectors")
        if "ix_memory_vectors_user_id" in existing_indexes:
            op.drop_index("ix_memory_vectors_user_id", table_name="memory_vectors")
        op.drop_table("memory_vectors")
