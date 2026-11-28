"""Idempotent bucket initialization: create the bucket and keep it private.

Run as a one-shot before the app starts: `python -m studio_worker.storage.init`.
"""

from __future__ import annotations

import logging
import sys
from typing import TYPE_CHECKING

from botocore.exceptions import ClientError

from studio_worker.observability import init_observability, shutdown_observability
from studio_worker.storage.config import StorageConfig
from studio_worker.storage.objects import make_client

if TYPE_CHECKING:
    from mypy_boto3_s3 import S3Client

_MISSING_BUCKET = {"404", "NoSuchBucket", "NotFound"}
_NO_POLICY = {"NoSuchBucketPolicy", "NoSuchPolicy", "404"}


def _code(error: ClientError) -> str:
    return str(error.response.get("Error", {}).get("Code", ""))


def ensure_bucket(client: S3Client, bucket: str) -> bool:
    """Create the bucket when missing and remove any bucket policy. Returns True if created."""
    created = False
    try:
        client.head_bucket(Bucket=bucket)
    except ClientError as error:
        if _code(error) not in _MISSING_BUCKET:
            raise
        try:
            client.create_bucket(Bucket=bucket)
            created = True
        except ClientError as create_error:
            if _code(create_error) not in {"BucketAlreadyOwnedByYou"}:
                raise
    # No bucket policy means no anonymous or cross-account access.
    try:
        client.delete_bucket_policy(Bucket=bucket)
    except ClientError as error:
        if _code(error) not in _NO_POLICY:
            raise
    return created


def main() -> int:
    init_observability("storage-init")
    try:
        config = StorageConfig.from_env()
        created = ensure_bucket(make_client(config), config.bucket)
        logging.getLogger("studio_worker").info(
            "bucket ready", extra={"status": "created" if created else "exists"}
        )
    finally:
        shutdown_observability()
    return 0


if __name__ == "__main__":
    sys.exit(main())
