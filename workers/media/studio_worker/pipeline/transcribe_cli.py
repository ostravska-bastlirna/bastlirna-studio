"""Transcription subprocess: `python -m studio_worker.pipeline.transcribe_cli ...`.

Runs faster-whisper on CPU (int8) with bounded threads. It is a separate process so
the worker can time it out, cancel it and kill it like any other tool. Output is raw
JSON; the transcript stage converts and validates it.

Input is raw 16 kHz mono float32 prepared by FFmpeg in the transcript stage, so the
model never decodes media itself (faster-whisper's PyAV path breaks with newer PyAV).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--audio", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--language", required=True)
    parser.add_argument("--prompt", default="")
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--model", required=True)
    parser.add_argument("--model-dir", type=Path, default=None)
    parser.add_argument("--offline", action="store_true")
    args = parser.parse_args(argv)
    if args.offline:
        # Production containers have no internet; models are provisioned in advance.
        os.environ["HF_HUB_OFFLINE"] = "1"

    import numpy as np
    from faster_whisper import WhisperModel

    audio = np.fromfile(args.audio, dtype=np.float32)

    model = WhisperModel(
        args.model,
        device="cpu",
        compute_type="int8",
        cpu_threads=args.threads,
        num_workers=1,
        download_root=str(args.model_dir) if args.model_dir else None,
    )
    segments, info = model.transcribe(
        audio,
        language=args.language,
        initial_prompt=args.prompt or None,
        word_timestamps=True,
        condition_on_previous_text=False,
        vad_filter=True,
    )
    result = {"model": args.model, "language": info.language, "segments": []}
    for index, segment in enumerate(segments):
        result["segments"].append(
            {
                "id": index,
                "start": segment.start,
                "end": segment.end,
                "text": segment.text.strip(),
                "words": [
                    {
                        "text": w.word.strip(),
                        "start": w.start,
                        "end": w.end,
                        "probability": w.probability,
                    }
                    for w in (segment.words or [])
                    if w.word.strip()
                ],
            }
        )
        print(f"progress {segment.end:.1f}", flush=True)  # read by the worker log
    partial = args.output.with_name(args.output.name + ".part")
    partial.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    partial.replace(args.output)
    return 0


if __name__ == "__main__":
    sys.exit(main())
