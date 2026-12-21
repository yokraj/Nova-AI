"""Desktop Controller orchestrating OS window control, input events, screen capture, OCR, and process management."""

from typing import Any, Dict, List, Optional
import structlog

from app.ai.automation.application_launcher import ApplicationLauncher
from app.ai.automation.clipboard_manager import ClipboardManager
from app.ai.automation.image_locator import ImageLocator
from app.ai.automation.interfaces import IDesktopController
from app.ai.automation.keyboard_controller import KeyboardController
from app.ai.automation.models import ImageMatch, OCRResult, WindowAction, WindowInfo
from app.ai.automation.mouse_controller import MouseController
from app.ai.automation.ocr_engine import OCREngine
from app.ai.automation.process_manager import ProcessManager
from app.ai.automation.screen_capture import ScreenCapture
from app.ai.automation.ui_element_detector import UIElementDetector
from app.ai.automation.window_manager import WindowManager
from app.ai.desktop_automation.security_engine import SecurityEngine

logger = structlog.get_logger("desktop_controller")


class DesktopController(IDesktopController):
    """High-level desktop automation orchestrator unifying mouse, keyboard, windows, OCR, and applications."""

    def __init__(self) -> None:
        self.window_mgr = WindowManager()
        self.mouse = MouseController()
        self.keyboard = KeyboardController()
        self.clipboard = ClipboardManager()
        self.launcher = ApplicationLauncher()
        self.processes = ProcessManager()
        self.capture = ScreenCapture()
        self.ocr = OCREngine()
        self.locator = ImageLocator()
        self.ui_detector = UIElementDetector()
        self._security = SecurityEngine()

    async def launch_application(
        self,
        app_name_or_path: str,
        args: Optional[str] = None,
        approval_token: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> WindowInfo:
        """Launch allowlisted desktop software application via server-gated launcher."""
        return await self.launcher.launch(
            app_name_or_path,
            args=args,
            approval_token=approval_token,
            user_id=user_id,
        )

    async def close_application(
        self,
        app_name_or_pid: Any,
        approval_token: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> bool:
        """Close software application via server-gated process manager."""
        return await self.processes.terminate(
            str(app_name_or_pid),
            approval_token=approval_token,
            user_id=user_id,
        )

    async def list_windows(self) -> List[WindowInfo]:
        """List active desktop windows."""
        return await self.window_mgr.list_windows()

    async def focus_window(
        self,
        title_or_handle: Any,
        approval_token: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> bool:
        """Bring window to foreground after ServerApprovalManager verification."""
        self._security.enforce_security_check(
            action_name="activate_window",
            approval_token=approval_token,
            arguments={"target": str(title_or_handle)},
            user_id=user_id,
            require_approval=True,
        )
        win = await self.window_mgr.focus_window(title_or_handle)
        return win.is_active

    async def control_window(
        self,
        title_or_handle: Any,
        action: WindowAction,
        approval_token: Optional[str] = None,
        user_id: Optional[str] = None,
        **kwargs: Any,
    ) -> WindowInfo:
        """Perform window action after ServerApprovalManager verification."""
        action_val = action.value if isinstance(action, WindowAction) else str(action).lower()
        self._security.enforce_security_check(
            action_name="close_window" if action == WindowAction.CLOSE else "desktop_action",
            approval_token=approval_token,
            arguments={"target": str(title_or_handle), "action": action_val},
            user_id=user_id,
            require_approval=True,
        )
        return await self.window_mgr.perform_action(title_or_handle, action, **kwargs)

    async def mouse_click(
        self,
        x: int,
        y: int,
        button: str = "left",
        approval_token: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> bool:
        """Click mouse at screen coordinates after ServerApprovalManager verification."""
        self._security.enforce_security_check(
            action_name="mouse_click",
            approval_token=approval_token,
            arguments={"x": x, "y": y, "button": button},
            user_id=user_id,
            require_approval=True,
        )
        await self.mouse.click(x, y, button=button)
        return True

    async def type_text(
        self,
        text: str,
        approval_token: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> bool:
        """Type text string after ServerApprovalManager verification."""
        self._security.enforce_security_check(
            action_name="keyboard_type",
            approval_token=approval_token,
            arguments={"text": text},
            user_id=user_id,
            require_approval=True,
        )
        await self.keyboard.type_text(text)
        return True

    async def copy_paste(
        self,
        text: str,
        approval_token: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> str:
        """Set text in clipboard and trigger paste hotkey after ServerApprovalManager verification."""
        self._security.enforce_security_check(
            action_name="keyboard_combination",
            approval_token=approval_token,
            arguments={"text": text, "keys": ["ctrl", "v"]},
            user_id=user_id,
            require_approval=True,
        )
        await self.clipboard.set_text(text)
        await self.keyboard.hotkey(["ctrl", "v"])
        return text

    async def extract_ocr_text(self, target: Optional[str] = None) -> OCRResult:
        """Extract text from screen capture or image file using OCR."""
        img_path = await self.capture.capture_full_screen()
        return await self.ocr.extract_text_from_image(img_path)

    async def locate_button_image(self, template_path: str) -> ImageMatch:
        """Locate button or icon using template matching."""
        return await self.locator.locate_template(template_path)
