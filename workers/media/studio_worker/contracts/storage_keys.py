"""Generated from packages/contracts/src/artifact.ts. Do not edit."""

from typing import Final

ULID_PATTERN: Final = "[0-9A-HJKMNP-TV-Z]{26}"
OBJECT_KEY_PATTERN: Final = "^recordings/[0-9A-HJKMNP-TV-Z]{26}/(originals|intermediate|previews|outputs)(/[a-z0-9_-][a-z0-9._-]{0,127})+$"
OBJECT_KEY_SEGMENT_PATTERN: Final = "[a-z0-9_-][a-z0-9._-]{0,127}"
OBJECT_KEY_MAX_LENGTH: Final = 512
STORAGE_AREAS: Final = ("originals", "intermediate", "previews", "outputs")
