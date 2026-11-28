from pathlib import Path

import pytest

from studio_worker.paths import UnsafePathError, safe_join


def test_joins_plain_segments(tmp_path: Path) -> None:
    result = safe_join(tmp_path, "rec_01", "camera.mp4")

    assert result == tmp_path.resolve() / "rec_01" / "camera.mp4"


@pytest.mark.parametrize(
    "segment",
    [
        "..",
        ".",
        "../etc",
        "a/b",
        "a\\b",
        "/etc/passwd",
        ".hidden",
        "",
        "x" * 129,
        "name with space",
    ],
)
def test_rejects_unsafe_segments(tmp_path: Path, segment: str) -> None:
    with pytest.raises(UnsafePathError):
        safe_join(tmp_path, segment)


def test_requires_a_segment(tmp_path: Path) -> None:
    with pytest.raises(UnsafePathError):
        safe_join(tmp_path)


def test_rejects_symlink_escaping_root(tmp_path: Path) -> None:
    root = tmp_path / "workspace"
    outside = tmp_path / "outside"
    root.mkdir()
    outside.mkdir()
    (root / "link").symlink_to(outside, target_is_directory=True)

    with pytest.raises(UnsafePathError):
        safe_join(root, "link", "secret.txt")
