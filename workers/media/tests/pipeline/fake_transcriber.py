"""Stand-in for the faster-whisper CLI: the synthetic audio contains no speech."""

import argparse
import json
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--output", required=True, type=Path)
parser.add_argument("--language", required=True)
args = parser.parse_args()
words = [
    ("Ahoj", 0.5, 0.9), ("všichni.", 1.0, 1.6),
    ("Dnes", 3.2, 3.5), ("postavíme", 3.6, 4.2), ("meteostanici", 4.3, 5.1),
    ("z", 6.9, 7.0), ("ESP32.", 7.1, 7.8),
]  # fmt: skip
segments = [
    {"id": 0, "start": 0.5, "end": 1.6, "text": "Ahoj všichni.",
     "words": [{"text": w, "start": s, "end": e, "probability": 0.9} for w, s, e in words[:2]]},
    {"id": 1, "start": 3.2, "end": 7.8, "text": "Dnes postavíme meteostanici z ESP32.",
     "words": [{"text": w, "start": s, "end": e, "probability": 0.8} for w, s, e in words[2:]]},
]  # fmt: skip
args.output.write_text(
    json.dumps({"model": "fake", "language": args.language, "segments": segments})
)
