"""Compatibility exports for PC screen lifecycle test setup."""

from .support_pc_screen_lifecycle import (
    _DEVICE,
    _SCREEN,
    FakeScreen,
    FakeSubprocess,
    offer,
    patch_worker_process,
)

__all__ = [
    "_DEVICE",
    "_SCREEN",
    "FakeScreen",
    "FakeSubprocess",
    "offer",
    "patch_worker_process",
]
