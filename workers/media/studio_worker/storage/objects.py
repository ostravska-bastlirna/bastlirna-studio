"""Streaming transfers with SHA-256 verification. Whole files are never held in memory."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

import boto3
from boto3.s3.transfer import TransferConfig
from botocore.config import Config
from botocore.exceptions import ClientError

from studio_worker.storage.config import StorageConfig
from studio_worker.storage.keys import validate_key

if TYPE_CHECKING:
    from mypy_boto3_s3 import S3Client

_CHUNK = 8 * 1024 * 1024
_MIB = 1024 * 1024

# Bounded parallelism so uploads never compete with media processing for CPU or I/O.
TRANSFER_CONFIG = TransferConfig(
    multipart_threshold=64 * _MIB,
    multipart_chunksize=64 * _MIB,
    max_concurrency=2,
    use_threads=True,
)


class ChecksumMismatchError(RuntimeError):
    """Downloaded or uploaded content does not match the recorded SHA-256."""


@dataclass(frozen=True)
class StoredObject:
    key: str
    size_bytes: int
    sha256: str | None
    content_type: str | None


def make_client(config: StorageConfig) -> S3Client:
    return boto3.client(
        "s3",
        endpoint_url=config.endpoint,
        aws_access_key_id=config.access_key_id,
        aws_secret_access_key=config.secret_access_key,
        region_name=config.region,
        config=Config(
            signature_version="s3v4",
            s3={"addressing_style": "path"},
            connect_timeout=5,
            read_timeout=120,
            retries={"max_attempts": 3, "mode": "standard"},
        ),
    )


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(_CHUNK):
            digest.update(chunk)
    return digest.hexdigest()


def head(client: S3Client, bucket: str, key: str) -> StoredObject | None:
    try:
        response = client.head_object(Bucket=bucket, Key=validate_key(key))
    except ClientError as error:
        if error.response.get("Error", {}).get("Code") in {"404", "NoSuchKey", "NotFound"}:
            return None
        raise
    return StoredObject(
        key=key,
        size_bytes=int(response["ContentLength"]),
        sha256=response.get("Metadata", {}).get("sha256"),
        content_type=response.get("ContentType"),
    )


def upload_file(
    client: S3Client, bucket: str, key: str, path: Path, *, content_type: str
) -> StoredObject:
    """Upload a local file and verify that the stored size matches."""
    validate_key(key)
    size = path.stat().st_size
    sha256 = sha256_file(path)
    client.upload_file(
        str(path),
        bucket,
        key,
        ExtraArgs={"ContentType": content_type, "Metadata": {"sha256": sha256}},
        Config=TRANSFER_CONFIG,
    )
    stored = head(client, bucket, key)
    if stored is None or stored.size_bytes != size or stored.sha256 != sha256:
        raise ChecksumMismatchError(f"stored object {key} does not match the uploaded file")
    return stored


def download_file(
    client: S3Client, bucket: str, key: str, destination: Path, *, expected_sha256: str | None
) -> StoredObject:
    """Download to `destination` atomically; the caller builds it with `safe_join`."""
    validate_key(key)
    partial = destination.with_name(destination.name + ".part")
    destination.parent.mkdir(parents=True, exist_ok=True)
    try:
        client.download_file(bucket, key, str(partial), Config=TRANSFER_CONFIG)
        actual = sha256_file(partial)
        if expected_sha256 is not None and actual != expected_sha256:
            raise ChecksumMismatchError(f"checksum mismatch for {key}")
        partial.replace(destination)
    finally:
        partial.unlink(missing_ok=True)
    return StoredObject(
        key=key, size_bytes=destination.stat().st_size, sha256=actual, content_type=None
    )
