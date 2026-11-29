"""Object storage as seen by pipeline stages: RustFS in production, a directory in tests."""

from __future__ import annotations

import shutil
from pathlib import Path
from typing import TYPE_CHECKING, Protocol

from studio_worker.paths import safe_join
from studio_worker.storage.keys import validate_key
from studio_worker.storage.objects import (
    ChecksumMismatchError,
    StoredObject,
    download_file,
    sha256_file,
    upload_file,
)

if TYPE_CHECKING:
    from mypy_boto3_s3 import S3Client


class ObjectStore(Protocol):
    def download(
        self, key: str, destination: Path, *, expected_sha256: str | None
    ) -> StoredObject: ...

    def upload(self, key: str, path: Path, *, content_type: str) -> StoredObject: ...


class S3ObjectStore:
    def __init__(self, client: S3Client, bucket: str) -> None:
        self._client = client
        self._bucket = bucket

    def download(self, key: str, destination: Path, *, expected_sha256: str | None) -> StoredObject:
        return download_file(
            self._client, self._bucket, key, destination, expected_sha256=expected_sha256
        )

    def upload(self, key: str, path: Path, *, content_type: str) -> StoredObject:
        return upload_file(self._client, self._bucket, key, path, content_type=content_type)


class LocalObjectStore:
    """Directory-backed store with the same key rules and checksum behavior (tests, dev)."""

    def __init__(self, root: Path) -> None:
        self._root = root

    def _path(self, key: str) -> Path:
        return safe_join(self._root, *validate_key(key).split("/"))

    def download(self, key: str, destination: Path, *, expected_sha256: str | None) -> StoredObject:
        source = self._path(key)
        destination.parent.mkdir(parents=True, exist_ok=True)
        partial = destination.with_name(destination.name + ".part")
        try:
            shutil.copyfile(source, partial)
            actual = sha256_file(partial)
            if expected_sha256 is not None and actual != expected_sha256:
                raise ChecksumMismatchError(f"checksum mismatch for {key}")
            partial.replace(destination)
        finally:
            partial.unlink(missing_ok=True)
        return StoredObject(
            key=key, size_bytes=destination.stat().st_size, sha256=actual, content_type=None
        )

    def upload(self, key: str, path: Path, *, content_type: str) -> StoredObject:
        target = self._path(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, target)
        return StoredObject(
            key=key,
            size_bytes=target.stat().st_size,
            sha256=sha256_file(target),
            content_type=content_type,
        )
