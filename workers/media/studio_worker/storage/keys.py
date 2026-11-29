"""Object keys scoped to one recording. Patterns come from packages/contracts."""

from __future__ import annotations

import re
from typing import Literal

from studio_worker.contracts.storage_keys import (
    OBJECT_KEY_MAX_LENGTH,
    OBJECT_KEY_PATTERN,
    STORAGE_AREAS,
)

StorageArea = Literal["originals", "intermediate", "previews", "outputs"]

_KEY = re.compile(OBJECT_KEY_PATTERN)


class InvalidObjectKeyError(ValueError):
    """The key would not match the shared object key contract."""


def validate_key(key: str) -> str:
    if len(key) > OBJECT_KEY_MAX_LENGTH or not _KEY.fullmatch(key):
        raise InvalidObjectKeyError(f"invalid object key: {key!r}")
    return key


def object_key(recording_id: str, area: StorageArea, *segments: str) -> str:
    if area not in STORAGE_AREAS:
        raise InvalidObjectKeyError(f"unknown storage area: {area!r}")
    return validate_key("/".join(("recordings", recording_id, area, *segments)))


def recording_prefix(recording_id: str) -> str:
    """Prefix for listing or retention of one recording; validated through a probe key."""
    validate_key(f"recordings/{recording_id}/outputs/probe")
    return f"recordings/{recording_id}/"
