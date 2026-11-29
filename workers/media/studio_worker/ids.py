"""ULIDs, identical in format to packages/db (TypeScript)."""

from __future__ import annotations

import os
import time

_CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def new_ulid(now_ms: int | None = None) -> str:
    timestamp = int(time.time() * 1000) if now_ms is None else now_ms
    if not 0 <= timestamp < 2**48:
        raise ValueError("timestamp out of ULID range")
    head = ""
    for _ in range(10):
        head = _CROCKFORD[timestamp % 32] + head
        timestamp //= 32
    tail = "".join(_CROCKFORD[byte % 32] for byte in os.urandom(16))
    return head + tail
