# syntax=docker/dockerfile:1.7
# Media worker: Python 3.12, FFmpeg 7.1 with libass and IBM Plex Mono from Debian 13.
# Build from the repository root: docker build -f infra/docker/worker.Dockerfile .
FROM python:3.12.15-slim-trixie@sha256:a0f57064cbdcd6285fa45f51237ab0b35ea8ebaed06a1f5973e89e19dfb86704

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never

# Fetch packages over HTTPS: some build hosts block outbound HTTP (port 80).
# fonts-ibm-plex is in contrib on Debian 13; the base image enables main only.
RUN sed -i -e 's|http://deb.debian.org|https://deb.debian.org|g' \
        -e 's|^Components: main$|Components: main contrib|' /etc/apt/sources.list.d/debian.sources \
    && grep -q '^Components: main contrib$' /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg fonts-ibm-plex \
    && rm -rf /var/lib/apt/lists/* \
    # Render needs FFmpeg 7+ (-/filter_complex) with libass; fail the build otherwise.
    && ffmpeg -hide_banner -version | head -n1 | grep -Eq '^ffmpeg version (n)?([7-9]|[1-9][0-9])\.' \
    && ffmpeg -hide_banner -filters | grep -q ' ass ' \
    && find /usr/share/fonts -name 'IBMPlexMono-SemiBold.*' | grep -q .

COPY --from=ghcr.io/astral-sh/uv:0.13.7 /uv /usr/local/bin/uv

WORKDIR /app
COPY workers/media/pyproject.toml workers/media/uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv uv sync --frozen --no-dev --no-install-project
COPY workers/media/studio_worker ./studio_worker
RUN --mount=type=cache,target=/root/.cache/uv uv sync --frozen --no-dev

# Same UID as the web image: both write the shared SQLite volume.
RUN useradd --uid 10010 --user-group --no-create-home --home-dir /nonexistent studio \
    && mkdir -p /data /workspace /models \
    && chown studio:studio /data /workspace /models

ENV PATH=/app/.venv/bin:$PATH \
    DATABASE_PATH=/data/studio.sqlite \
    WORKSPACE_DIR=/workspace \
    WHISPER_MODEL_DIR=/models \
    WHISPER_OFFLINE=1

USER studio
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD ["python", "-m", "studio_worker.health"]
CMD ["python", "-m", "studio_worker"]
