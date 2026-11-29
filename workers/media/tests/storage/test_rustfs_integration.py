"""Storage against a real, throwaway RustFS container with the production hardening flags.

The image reference is read from docker-compose.yml so the test always covers the pinned
version. Skipped when Docker is not available.
"""

from __future__ import annotations

import hashlib
import json
import re
import secrets
import shutil
import subprocess
import time
import urllib.error
import urllib.request
from collections.abc import Iterator
from pathlib import Path

import pytest
from botocore.exceptions import ClientError

from studio_worker.paths import safe_join
from studio_worker.storage import objects
from studio_worker.storage.config import StorageConfig
from studio_worker.storage.init import ensure_bucket
from studio_worker.storage.keys import InvalidObjectKeyError, object_key
from studio_worker.storage.objects import (
    ChecksumMismatchError,
    download_file,
    head,
    make_client,
    upload_file,
)

pytestmark = pytest.mark.integration

REPO = Path(__file__).resolve().parents[4]
RECORDING = "01JDZ8Q6V3W2X4Y5Z6A7B8C9DE"
BUCKET = "bastlirna-studio-test"


def _pinned_image() -> str:
    compose = (REPO / "docker-compose.yml").read_text(encoding="utf-8")
    match = re.search(r"image:\s*(rustfs/rustfs:\S+)", compose)
    assert match, "rustfs image not found in docker-compose.yml"
    return match.group(1)


def _docker(*args: str, timeout: float = 120) -> str:
    docker = shutil.which("docker")
    assert docker is not None
    result = subprocess.run(  # noqa: S603 - fixed argument list, no shell
        [docker, *args], capture_output=True, text=True, timeout=timeout, check=True
    )
    return result.stdout.strip()


@pytest.fixture(scope="module")
def rustfs() -> Iterator[StorageConfig]:
    if shutil.which("docker") is None:
        pytest.skip("docker is not installed")
    try:
        _docker("info", "--format", "{{.ServerVersion}}", timeout=20)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
        pytest.skip("docker daemon is not reachable")

    access, secret = secrets.token_hex(12), secrets.token_hex(24)
    name = f"bastlirna-studio-test-rustfs-{secrets.token_hex(4)}"
    _docker(
        "run", "-d", "--rm", "--name", name,
        "--read-only", "--tmpfs", "/tmp:size=64m",
        # tmpfs mounts are root-owned by default; RustFS runs as 10001 (as in its image).
        "--tmpfs", "/data:uid=10001,gid=10001,mode=0700",
        "--tmpfs", "/logs:uid=10001,gid=10001,mode=0700",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
        "--memory", "1g", "--pids-limit", "256",
        "-e", f"RUSTFS_ACCESS_KEY={access}", "-e", f"RUSTFS_SECRET_KEY={secret}",
        "-e", "RUSTFS_VOLUMES=/data", "-e", "RUSTFS_CONSOLE_ENABLE=false",
        "-p", "127.0.0.1::9000",
        _pinned_image(),
    )  # fmt: skip
    try:
        port = _docker("port", name, "9000/tcp").splitlines()[0].rsplit(":", 1)[1]
        endpoint = f"http://127.0.0.1:{port}"
        deadline = time.monotonic() + 60
        while True:
            try:
                with urllib.request.urlopen(f"{endpoint}/health", timeout=2):  # noqa: S310
                    break
            except (urllib.error.URLError, ConnectionError):
                if time.monotonic() > deadline:
                    raise
                time.sleep(0.5)
        yield StorageConfig(
            endpoint=endpoint, bucket=BUCKET, access_key_id=access, secret_access_key=secret
        )
    finally:
        _docker("rm", "-f", name, timeout=60)


def _anonymous_status(url: str) -> int:
    try:
        with urllib.request.urlopen(url, timeout=5):  # noqa: S310 - local test endpoint
            return 200
    except urllib.error.HTTPError as error:
        return error.code


def test_bucket_initialization_is_idempotent(rustfs: StorageConfig) -> None:
    client = make_client(rustfs)

    first = ensure_bucket(client, rustfs.bucket)
    second = ensure_bucket(client, rustfs.bucket)

    assert (first, second) == (True, False)


def test_upload_and_download_round_trip_with_checksum(
    rustfs: StorageConfig, tmp_path: Path
) -> None:
    client = make_client(rustfs)
    ensure_bucket(client, rustfs.bucket)
    data = secrets.token_bytes(256 * 1024)
    source = tmp_path / "camera.mp4"
    source.write_bytes(data)
    key = object_key(RECORDING, "originals", "camera", "part-01.mp4")

    stored = upload_file(client, rustfs.bucket, key, source, content_type="video/mp4")
    destination = safe_join(tmp_path / "workspace", RECORDING, "camera.mp4")
    downloaded = download_file(
        client, rustfs.bucket, key, destination, expected_sha256=stored.sha256
    )

    assert stored.sha256 == hashlib.sha256(data).hexdigest()
    assert stored.content_type == "video/mp4"
    assert downloaded.sha256 == stored.sha256
    assert destination.read_bytes() == data
    assert not destination.with_name("camera.mp4.part").exists()


def test_multipart_upload_keeps_integrity(
    rustfs: StorageConfig, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from boto3.s3.transfer import TransferConfig

    monkeypatch.setattr(
        objects,
        "TRANSFER_CONFIG",
        TransferConfig(multipart_threshold=5 * 1024 * 1024, multipart_chunksize=5 * 1024 * 1024),
    )
    client = make_client(rustfs)
    ensure_bucket(client, rustfs.bucket)
    source = tmp_path / "big.bin"
    source.write_bytes(secrets.token_bytes(12 * 1024 * 1024))
    key = object_key(RECORDING, "intermediate", "big.bin")

    stored = objects.upload_file(
        client, rustfs.bucket, key, source, content_type="application/octet-stream"
    )

    assert stored.size_bytes == source.stat().st_size


def test_download_detects_checksum_mismatch(rustfs: StorageConfig, tmp_path: Path) -> None:
    client = make_client(rustfs)
    ensure_bucket(client, rustfs.bucket)
    source = tmp_path / "a.txt"
    source.write_text("original", encoding="utf-8")
    key = object_key(RECORDING, "outputs", "transcript", "a.txt")
    upload_file(client, rustfs.bucket, key, source, content_type="text/plain")
    destination = tmp_path / "out" / "a.txt"

    with pytest.raises(ChecksumMismatchError):
        download_file(client, rustfs.bucket, key, destination, expected_sha256="0" * 64)
    assert not destination.exists()
    assert not destination.with_name("a.txt.part").exists()


def test_missing_object_and_invalid_key(rustfs: StorageConfig) -> None:
    client = make_client(rustfs)
    ensure_bucket(client, rustfs.bucket)

    assert head(client, rustfs.bucket, object_key(RECORDING, "outputs", "missing.mp4")) is None
    with pytest.raises(InvalidObjectKeyError):
        head(client, rustfs.bucket, f"recordings/{RECORDING}/outputs/../../etc")


def test_anonymous_and_wrong_credentials_are_denied(rustfs: StorageConfig, tmp_path: Path) -> None:
    client = make_client(rustfs)
    ensure_bucket(client, rustfs.bucket)
    source = tmp_path / "secret.txt"
    source.write_text("private", encoding="utf-8")
    key = object_key(RECORDING, "outputs", "secret.txt")
    upload_file(client, rustfs.bucket, key, source, content_type="text/plain")

    assert _anonymous_status(f"{rustfs.endpoint}/{rustfs.bucket}/{key}") == 403
    assert _anonymous_status(f"{rustfs.endpoint}/{rustfs.bucket}") == 403

    intruder = make_client(
        StorageConfig(
            endpoint=rustfs.endpoint,
            bucket=rustfs.bucket,
            access_key_id="intruder",
            secret_access_key="wrong-secret-wrong-secret",
        )
    )
    with pytest.raises(ClientError):
        intruder.get_object(Bucket=rustfs.bucket, Key=key)


def test_initialization_removes_a_public_bucket_policy(
    rustfs: StorageConfig, tmp_path: Path
) -> None:
    client = make_client(rustfs)
    ensure_bucket(client, rustfs.bucket)
    source = tmp_path / "p.txt"
    source.write_text("private", encoding="utf-8")
    key = object_key(RECORDING, "outputs", "p.txt")
    upload_file(client, rustfs.bucket, key, source, content_type="text/plain")
    public = {
        "Version": "2012-10-17",
        "Statement": [
            {
                "Effect": "Allow",
                "Principal": {"AWS": ["*"]},
                "Action": ["s3:GetObject"],
                "Resource": [f"arn:aws:s3:::{rustfs.bucket}/*"],
            }
        ],
    }
    client.put_bucket_policy(Bucket=rustfs.bucket, Policy=json.dumps(public))
    assert _anonymous_status(f"{rustfs.endpoint}/{rustfs.bucket}/{key}") == 200

    ensure_bucket(client, rustfs.bucket)

    assert _anonymous_status(f"{rustfs.endpoint}/{rustfs.bucket}/{key}") == 403
