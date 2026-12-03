"""Short fades remove sample discontinuities without overlap or A/V timing shifts."""

from __future__ import annotations

from collections.abc import Sequence

EDGE_FADE_SECONDS = 0.008


def edge_fades(duration: float) -> str:
    fade = min(EDGE_FADE_SECONDS, duration / 2)
    return f"afade=t=in:st=0:d={fade:.6f},afade=t=out:st={duration - fade:.6f}:d={fade:.6f}"


def splice_graph(
    source: str,
    spans: Sequence[tuple[float, float]],
    *,
    intro: float = 0,
    outro: float = 0,
    output: str = "audio",
) -> str:
    lines = [f"{source}asplit={len(spans)}" + "".join(f"[a{i}]" for i in range(len(spans)))]
    labels: list[str] = []
    if intro > 0:
        lines.append(f"anullsrc=r=48000:cl=stereo,atrim=duration={intro:.6f}[pre]")
        labels.append("[pre]")
    for i, (start, end) in enumerate(spans):
        lines.append(
            f"[a{i}]atrim=start={start:.6f}:end={end:.6f},asetpts=PTS-STARTPTS,"
            f"{edge_fades(end - start)},aformat=sample_rates=48000:channel_layouts=stereo[s{i}]"
        )
        labels.append(f"[s{i}]")
    if outro > 0:
        lines.append(f"anullsrc=r=48000:cl=stereo,atrim=duration={outro:.6f}[post]")
        labels.append("[post]")
    lines.append("".join(labels) + f"concat=n={len(labels)}:v=0:a=1[{output}]")
    return ";\n".join(lines) + "\n"
