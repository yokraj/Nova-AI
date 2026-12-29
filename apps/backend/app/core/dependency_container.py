"""Dependency injection container mapping for Nova AI.

Implements provider registries, singleton caching, factory builders,
and FastAPI helper resolution adapters for core repositories and services.
"""

from typing import Any, Callable, Dict, Type, TypeVar
from sqlalchemy.ext.asyncio import AsyncSession
import structlog

from app.database.unit_of_work import UnitOfWork
from app.identity.infrastructure.token_repository import RefreshTokenRepository
from app.identity.infrastructure.user_repository import UserRepository
from app.identity.services.auth_service import AuthService
from app.identity.services.user_service import UserService

logger = structlog.get_logger(__name__)
T = TypeVar("T")


class Provider:
    """Base abstract provider interface."""

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        """Resolves the dependency value.

        Raises:
            NotImplementedError: If not overridden by subclass.
        """
        raise NotImplementedError


class SingletonProvider(Provider):
    """Caches and returns a single resolved instance of a dependency."""

    def __init__(
        self, factory: Callable[..., Any], *args: Any, **kwargs: Any
    ) -> None:
        self._factory = factory
        self._args = args
        self._kwargs = kwargs
        self._instance: Any = None

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        if self._instance is None:
            logger.debug(
                "resolving_singleton_dependency",
                factory=self._factory.__name__
                if hasattr(self._factory, "__name__")
                else str(self._factory),
            )
            self._instance = self._factory(*self._args, **self._kwargs)
        return self._instance


class FactoryProvider(Provider):
    """Instantiates a fresh instance of a dependency on every call."""

    def __init__(
        self, factory: Callable[..., Any], *args: Any, **kwargs: Any
    ) -> None:
        self._factory = factory
        self._args = args
        self._kwargs = kwargs

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        logger.debug(
            "resolving_factory_dependency",
            factory=self._factory.__name__
            if hasattr(self._factory, "__name__")
            else str(self._factory),
        )
        return self._factory(*self._args, **self._kwargs)


class DependencyContainer:
    """Central container registering interfaces and resolving dependencies."""

    def __init__(self) -> None:
        self._providers: Dict[Type[Any], Provider] = {}

    def register(self, interface: Type[T], provider: Provider) -> None:
        """Registers a provider for a target interface or class type.

        Args:
            interface: The interface or implementation class key to map.
            provider: The provider instance producing the target dependency.
        """
        self._providers[interface] = provider

    def resolve(self, interface: Type[T]) -> T:
        """Resolves and returns a registered dependency for an interface.

        Args:
            interface: The interface or implementation class key to resolve.

        Returns:
            The resolved dependency instance.
        """
        provider = self._providers.get(interface)
        if not provider:
            logger.error(
                "dependency_resolution_failed",
                interface=interface.__name__
                if hasattr(interface, "__name__")
                else str(interface),
            )
            raise ValueError(
                f"No provider registered for interface: {interface}"
            )
        return provider()

    def clear(self) -> None:
        """Clears all registered providers and caches."""
        self._providers.clear()


# Global dependency container instance
container = DependencyContainer()


def resolve(interface: Type[T]) -> T:
    """Utility hook resolving dependencies directly from the global container.

    Args:
        interface: The interface or class to resolve.

    Returns:
        The resolved dependency instance.
    """
    return container.resolve(interface)


# ==========================================================
# Core Infrastructure Dependency Providers
# ==========================================================


def register_request_dependencies(session: AsyncSession) -> None:
    """Registers database repositories and business services bound to request session.

    Args:
        session: Active request SQLAlchemy AsyncSession.
    """
    # 1. Register UnitOfWork
    uow = UnitOfWork()
    # Bind UoW session directly for inline repository consistency
    uow.session = session
    container.register(UnitOfWork, SingletonProvider(lambda: uow))

    # 2. Register Repositories
    from app.identity.infrastructure.session_repository import SessionRepository
    from app.identity.repositories.interfaces import (
        IUserRepository,
        ISessionRepository,
        IRefreshTokenRepository,
    )

    user_repo = UserRepository(session)
    token_repo = RefreshTokenRepository(session)
    session_repo = SessionRepository(session)

    container.register(UserRepository, SingletonProvider(lambda: user_repo))
    container.register(
        RefreshTokenRepository, SingletonProvider(lambda: token_repo)
    )
    container.register(
        SessionRepository, SingletonProvider(lambda: session_repo)
    )

    container.register(IUserRepository, SingletonProvider(lambda: user_repo))
    container.register(
        IRefreshTokenRepository, SingletonProvider(lambda: token_repo)
    )
    container.register(
        ISessionRepository, SingletonProvider(lambda: session_repo)
    )

    # 2.5 Register Conversation Repositories
    from app.conversation.repositories import (
        ConversationRepository,
        MessageRepository,
        AttachmentRepository,
        IConversationRepository,
        IMessageRepository,
        IAttachmentRepository,
    )
    conv_repo = ConversationRepository(session)
    msg_repo = MessageRepository(session)
    attach_repo = AttachmentRepository(session)

    container.register(
        ConversationRepository, SingletonProvider(lambda: conv_repo)
    )
    container.register(
        MessageRepository, SingletonProvider(lambda: msg_repo)
    )
    container.register(
        AttachmentRepository, SingletonProvider(lambda: attach_repo)
    )

    container.register(
        IConversationRepository, SingletonProvider(lambda: conv_repo)
    )
    container.register(
        IMessageRepository, SingletonProvider(lambda: msg_repo)
    )
    container.register(
        IAttachmentRepository, SingletonProvider(lambda: attach_repo)
    )

    # 3. Register Services
    from app.identity.services.password_hasher import PasswordHasher
    from app.identity.services.jwt_service import JwtService
    from app.identity.services.security_facade import SecurityService
    from app.identity.services.interfaces import IPasswordHasher, ITokenService

    from app.identity.infrastructure.security import (
        JWT_SECRET_KEY,
        JWT_ALGORITHM,
        ACCESS_TOKEN_EXPIRE_MINUTES,
        REFRESH_TOKEN_EXPIRE_DAYS,
    )

    hasher = PasswordHasher()
    jwt_service = JwtService(
        secret_key=JWT_SECRET_KEY,
        algorithm=JWT_ALGORITHM,
        access_token_expire_minutes=ACCESS_TOKEN_EXPIRE_MINUTES,
        refresh_token_expire_days=REFRESH_TOKEN_EXPIRE_DAYS,
    )
    security_service = SecurityService(hasher, jwt_service, token_repo)

    container.register(PasswordHasher, SingletonProvider(lambda: hasher))
    container.register(JwtService, SingletonProvider(lambda: jwt_service))
    container.register(
        SecurityService, SingletonProvider(lambda: security_service)
    )

    container.register(IPasswordHasher, SingletonProvider(lambda: hasher))
    container.register(ITokenService, SingletonProvider(lambda: jwt_service))

    user_service = UserService(user_repo)
    auth_service = AuthService(uow, user_repo, token_repo)
    container.register(UserService, SingletonProvider(lambda: user_service))
    container.register(AuthService, SingletonProvider(lambda: auth_service))

    # 4. Register Use Cases
    from app.identity.application.use_cases import (
        RegisterUserUseCase,
        LoginUseCase,
        RefreshTokenUseCase,
        LogoutUseCase,
        GetProfileUseCase,
        UpdateProfileUseCase,
    )

    register_uc = RegisterUserUseCase(uow, user_repo, hasher)
    login_uc = LoginUseCase(uow, user_repo, security_service, session_repo)
    refresh_uc = RefreshTokenUseCase(uow, user_repo, security_service)
    logout_uc = LogoutUseCase(uow, token_repo)
    get_profile_uc = GetProfileUseCase(user_repo)
    update_profile_uc = UpdateProfileUseCase(uow, user_repo)

    container.register(RegisterUserUseCase, SingletonProvider(lambda: register_uc))
    container.register(LoginUseCase, SingletonProvider(lambda: login_uc))
    container.register(RefreshTokenUseCase, SingletonProvider(lambda: refresh_uc))
    container.register(LogoutUseCase, SingletonProvider(lambda: logout_uc))
    container.register(GetProfileUseCase, SingletonProvider(lambda: get_profile_uc))
    container.register(UpdateProfileUseCase, SingletonProvider(lambda: update_profile_uc))

    # 4.5 Register Conversation Use Cases
    from app.conversation.application.use_cases import (
        CreateConversationUseCase,
        SendMessageUseCase,
        ListConversationsUseCase,
        GetConversationUseCase,
        RenameConversationUseCase,
        ArchiveConversationUseCase,
        DeleteConversationUseCase,
        RestoreConversationUseCase,
        GetMessagesUseCase,
    )

    create_conv_uc = CreateConversationUseCase(uow, conv_repo)
    send_msg_uc = SendMessageUseCase(uow, conv_repo, msg_repo, attach_repo)
    list_conv_uc = ListConversationsUseCase(conv_repo, msg_repo)
    get_conv_uc = GetConversationUseCase(conv_repo)
    rename_conv_uc = RenameConversationUseCase(uow, conv_repo)
    archive_conv_uc = ArchiveConversationUseCase(uow, conv_repo)
    delete_conv_uc = DeleteConversationUseCase(uow, conv_repo)
    restore_conv_uc = RestoreConversationUseCase(uow, conv_repo)
    get_msgs_uc = GetMessagesUseCase(conv_repo, msg_repo, attach_repo)

    container.register(
        CreateConversationUseCase, SingletonProvider(lambda: create_conv_uc)
    )
    container.register(
        SendMessageUseCase, SingletonProvider(lambda: send_msg_uc)
    )
    container.register(
        ListConversationsUseCase, SingletonProvider(lambda: list_conv_uc)
    )
    container.register(
        GetConversationUseCase, SingletonProvider(lambda: get_conv_uc)
    )
    container.register(
        RenameConversationUseCase, SingletonProvider(lambda: rename_conv_uc)
    )
    container.register(
        ArchiveConversationUseCase, SingletonProvider(lambda: archive_conv_uc)
    )
    container.register(
        DeleteConversationUseCase, SingletonProvider(lambda: delete_conv_uc)
    )
    container.register(
        RestoreConversationUseCase, SingletonProvider(lambda: restore_conv_uc)
    )
    container.register(
        GetMessagesUseCase, SingletonProvider(lambda: get_msgs_uc)
    )

    # 4.7 Register Conversation Services
    from app.conversation.services import (
        ConversationTitleGenerator,
        TokenCounter,
        ContextWindowService,
        ConversationService,
        ITokenCounter,
        IContextWindowService,
        IConversationService,
    )

    title_gen = ConversationTitleGenerator()
    token_cnt = TokenCounter()
    ctx_window = ContextWindowService(token_cnt)
    conv_service = ConversationService(uow, conv_repo, msg_repo, title_gen)

    container.register(
        ConversationTitleGenerator, SingletonProvider(lambda: title_gen)
    )
    container.register(TokenCounter, SingletonProvider(lambda: token_cnt))
    container.register(ITokenCounter, SingletonProvider(lambda: token_cnt))
    container.register(
        ContextWindowService, SingletonProvider(lambda: ctx_window)
    )
    container.register(
        IContextWindowService, SingletonProvider(lambda: ctx_window)
    )
    container.register(
        ConversationService, SingletonProvider(lambda: conv_service)
    )
    container.register(
        IConversationService, SingletonProvider(lambda: conv_service)
    )


def register_ai_gateway_dependencies() -> None:
    """Registers singleton providers for the AI Gateway registries, costs estimators, and service."""
    from app.ai.cost import CostEstimator
    from app.ai.gateway import AiGatewayService
    from app.ai.health import HealthMonitor
    from app.ai.registry import ModelRegistry, ProviderRegistry
    from app.core.config import settings

    # Legacy Setup
    provider_registry = ProviderRegistry()
    model_registry = ModelRegistry()
    cost_estimator = CostEstimator(model_registry)
    health_monitor = HealthMonitor()
    ai_gateway = AiGatewayService(
        provider_registry=provider_registry,
        model_registry=model_registry,
        cost_estimator=cost_estimator,
        health_monitor=health_monitor,
        default_model=settings.AI_DEFAULT_MODEL,
        max_retries=settings.AI_MAX_RETRIES,
        timeout_seconds=settings.AI_TIMEOUT_SECONDS,
    )

    container.register(
        ProviderRegistry, SingletonProvider(lambda: provider_registry)
    )
    container.register(
        ModelRegistry, SingletonProvider(lambda: model_registry)
    )
    container.register(
        CostEstimator, SingletonProvider(lambda: cost_estimator)
    )
    container.register(
        HealthMonitor, SingletonProvider(lambda: health_monitor)
    )
    container.register(
        AiGatewayService, SingletonProvider(lambda: ai_gateway)
    )

    # Enterprise AI Gateway V2 Setup
    from app.ai.gateway import (
        IAIGateway,
        AIGateway,
        ProviderRegistry as ProviderRegistryV2,
        ModelRegistry as ModelRegistryV2,
        ProviderFactory,
        RetryPolicy,
        TimeoutPolicy,
    )
    from app.ai.providers.ollama import OllamaConfig, OllamaClient, OllamaProvider
    from app.ai.models import AIModelInfo, ModelType, ProviderCapability

    prov_registry_v2 = ProviderRegistryV2()
    model_registry_v2 = ModelRegistryV2()

    # Register default Ollama model in ModelRegistryV2
    model_registry_v2.register_model(
        AIModelInfo(
            name="llama3",
            type=ModelType.TEXT,
            context_window=2048,
            max_output_tokens=500,
            capabilities=[ProviderCapability.CHAT, ProviderCapability.EMBEDDINGS],
        ),
        is_default=True,
    )
    model_registry_v2.register_model(
        AIModelInfo(
            name="qwen2.5-coder",
            type=ModelType.TEXT,
            context_window=32768,
            max_output_tokens=4096,
            capabilities=[ProviderCapability.CHAT],
        )
    )
    model_registry_v2.register_model(
        AIModelInfo(
            name="deepseek-r1-distill-qwen",
            type=ModelType.TEXT,
            context_window=16384,
            max_output_tokens=4096,
            capabilities=[ProviderCapability.CHAT],
        )
    )
    model_registry_v2.register_model(
        AIModelInfo(
            name="nomic-embed-text",
            type=ModelType.TEXT,
            context_window=8192,
            max_output_tokens=0,
            capabilities=[ProviderCapability.EMBEDDINGS],
        )
    )
    model_registry_v2.register_model(
        AIModelInfo(
            name="qwen2.5-vl",
            type=ModelType.MULTIMODAL,
            context_window=16384,
            max_output_tokens=4096,
            capabilities=[ProviderCapability.VISION],
        )
    )

    ollama_config = OllamaConfig()
    ollama_client = OllamaClient(ollama_config)
    ollama_provider = OllamaProvider(ollama_config, ollama_client)
    prov_registry_v2.register("ollama", ollama_provider)

    factory_v2 = ProviderFactory(prov_registry_v2)
    retry_v2 = RetryPolicy()
    timeout_v2 = TimeoutPolicy()

    ai_gateway_v2 = AIGateway(
        provider_registry=prov_registry_v2,
        model_registry=model_registry_v2,
        factory=factory_v2,
        retry_policy=retry_v2,
        timeout_policy=timeout_v2,
    )

    container.register(
        ProviderRegistryV2, SingletonProvider(lambda: prov_registry_v2)
    )
    container.register(
        ModelRegistryV2, SingletonProvider(lambda: model_registry_v2)
    )
    container.register(
        AIGateway, SingletonProvider(lambda: ai_gateway_v2)
    )
    container.register(
        IAIGateway, SingletonProvider(lambda: ai_gateway_v2)
    )


def register_workflow_dependencies() -> None:
    """Registers singleton providers for Workflow event bus, execution engine, and service."""
    from app.automation.engine import WorkflowExecutionEngine
    from app.automation.event_bus import EventBus
    from app.automation.services import WorkflowService

    event_bus = EventBus()
    execution_engine = WorkflowExecutionEngine(event_bus)
    workflow_service = WorkflowService(execution_engine)

    container.register(EventBus, SingletonProvider(lambda: event_bus))
    container.register(
        WorkflowExecutionEngine, SingletonProvider(lambda: execution_engine)
    )
    container.register(
        WorkflowService, SingletonProvider(lambda: workflow_service)
    )


def register_runtime_dependencies() -> None:
    """Registers singleton providers for the Runtime Kernel and Runtime Manager."""
    from app.runtime.kernel import RuntimeKernel
    from app.runtime.runtime_manager import RuntimeManager

    kernel = RuntimeKernel()
    runtime_manager = RuntimeManager(kernel)

    container.register(RuntimeKernel, SingletonProvider(lambda: kernel))
    container.register(RuntimeManager, SingletonProvider(lambda: runtime_manager))



