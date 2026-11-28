"""Storage configuration from the environment. Values never get logged."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass, field
from urllib.parse import urlparse


class StorageConfigError(ValueError):
    """Missing or invalid storage settings."""


@dataclass(frozen=True)
class StorageConfig:
    endpoint: str
    bucket: str
    access_key_id: str = field(repr=False)
    secret_access_key: str = field(repr=False)
    region: str = "us-east-1"

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> StorageConfig:
        source = os.environ if env is None else env
        missing = [
            name
            for name in ("S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY")
            if not source.get(name)
        ]
        if missing:
            raise StorageConfigError(f"missing storage settings: {', '.join(missing)}")
        endpoint = source["S3_ENDPOINT"]
        parsed = urlparse(endpoint)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.hostname
            or parsed.path not in {"", "/"}
        ):
            raise StorageConfigError("S3_ENDPOINT must be an http(s) origin without a path")
        return cls(
            endpoint=endpoint.rstrip("/"),
            bucket=source["S3_BUCKET"],
            access_key_id=source["S3_ACCESS_KEY_ID"],
            secret_access_key=source["S3_SECRET_ACCESS_KEY"],
            region=source.get("S3_REGION") or "us-east-1",
        )
