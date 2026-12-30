"""Database session configuration and initialization for Nova AI.

Exposes connection setup, engine initialization, session maker, and the
get_db async generator dependency used in FastAPI path operators.
"""

from typing import AsyncGenerator
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine
from app.core.config import settings

SQLITE_BUSY_TIMEOUT_MS = 5000


def configure_sqlite_engine(target_engine: AsyncEngine, busy_timeout_ms: int = SQLITE_BUSY_TIMEOUT_MS) -> None:
    """Attaches a single connect listener enabling foreign keys and busy timeout for SQLite."""
    timeout_val = max(0, int(busy_timeout_ms))

    @event.listens_for(target_engine.sync_engine, "connect")
    def _set_sqlite_pragmas(dbapi_connection, _connection_record) -> None:
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute(f"PRAGMA busy_timeout={timeout_val}")
        finally:
            cursor.close()


db_url = settings.get_database_url
engine_kwargs = {
    "echo": settings.DB_ECHO,
}
if db_url.startswith("sqlite"):
    engine_kwargs["connect_args"] = {"timeout": SQLITE_BUSY_TIMEOUT_MS / 1000.0}
else:
    engine_kwargs.update({
        "pool_pre_ping": True,
        "pool_size": 20,
        "max_overflow": 10,
    })

# Create the async engine with connection options
engine = create_async_engine(db_url, **engine_kwargs)
if db_url.startswith("sqlite"):
    configure_sqlite_engine(engine, SQLITE_BUSY_TIMEOUT_MS)

# Asynchronous session factory configured for automatic cleanup and transactions
SessionLocal = async_sessionmaker(
    bind=engine,
    autocommit=False,
    autoflush=False,
    expire_on_commit=False,
)


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """Dependency that yields a database session and handles transaction cleanup.

    Yields:
        An active SQLAlchemy AsyncSession.
    """
    async with SessionLocal() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise
