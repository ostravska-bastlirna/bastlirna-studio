import hashlib
from pathlib import Path

import pytest

from studio_worker.storage.config import StorageConfig, StorageConfigError
from studio_worker.storage.keys import InvalidObjectKeyError, object_key, recording_prefix
from studio_worker.storage.objects import sha256_file

RECORDING = "01JDZ8Q6V3W2X4Y5Z6A7B8C9DE"
ENV = {
    "S3_ENDPOINT": "http://bastlirna-studio-rustfs:9000",
    "S3_BUCKET": "bastlirna-studio-media",
    "S3_ACCESS_KEY_ID": "access-key-value",
    "S3_SECRET_ACCESS_KEY": "secret-key-value",
}


def test_config_reads_environment_and_hides_secrets() -> None:
    config = StorageConfig.from_env(ENV)

    assert config.region == "us-east-1"
    assert "secret-key-value" not in repr(config)
    assert "access-key-value" not in repr(config)


@pytest.mark.parametrize("missing", list(ENV))
def test_config_requires_every_setting(missing: str) -> None:
    with pytest.raises(StorageConfigError, match=missing):
        StorageConfig.from_env({k: v for k, v in ENV.items() if k != missing})


@pytest.mark.parametrize(
    "endpoint", ["ftp://rustfs:9000", "rustfs:9000", "http://rustfs:9000/bucket"]
)
def test_config_rejects_bad_endpoints(endpoint: str) -> None:
    with pytest.raises(StorageConfigError):
        StorageConfig.from_env({**ENV, "S3_ENDPOINT": endpoint})


def test_object_keys_follow_the_contract() -> None:
    assert object_key(RECORDING, "originals", "camera", "part-01.mp4") == (
        f"recordings/{RECORDING}/originals/camera/part-01.mp4"
    )
    assert recording_prefix(RECORDING) == f"recordings/{RECORDING}/"


@pytest.mark.parametrize(
    "segments",
    [("..", "x"), ("camera/../x",), ("Camera.MP4",), (), (".hidden",), ("a" * 129,)],
)
def test_object_keys_reject_unsafe_segments(segments: tuple[str, ...]) -> None:
    with pytest.raises(InvalidObjectKeyError):
        object_key(RECORDING, "outputs", *segments)


def test_object_keys_reject_foreign_ids_and_areas() -> None:
    with pytest.raises(InvalidObjectKeyError):
        object_key("../other", "outputs", "x")
    with pytest.raises(InvalidObjectKeyError):
        object_key(RECORDING, "secrets", "x")  # type: ignore[arg-type]
    with pytest.raises(InvalidObjectKeyError):
        recording_prefix("x")


def test_sha256_streams_files_larger_than_one_chunk(tmp_path: Path) -> None:
    data = bytes(range(256)) * (40 * 1024)  # 10 MiB, more than the 8 MiB read chunk
    path = tmp_path / "data.bin"
    path.write_bytes(data)

    assert sha256_file(path) == hashlib.sha256(data).hexdigest()
