"""Editorial suggestions from a long transcript with a small model.

1. Split the transcript into chunks of whole sentences (bounded by characters).
2. Per chunk: summary, talk start, Q&A start, clip candidates, chapter starts.
3. Validate every item against the transcript; drop invalid ones with a warning.
4. Merge overlapping candidates; one final call ranks them and writes title,
   description, keywords and chapters from the summaries only.
5. Build contract-shaped edit decisions, highlights, chapters and YouTube metadata.

Malformed JSON is retried a bounded number of times. When something cannot be produced
or validated, the result is marked `review_required` instead of guessing.
"""

from __future__ import annotations

import math
import re
import unicodedata
from bisect import bisect_right
from collections.abc import Sequence
from dataclasses import dataclass, field, replace
from typing import Any

from pydantic import BaseModel, ValidationError

from studio_worker.ai.prompts import (
    BANNED_TERMS,
    PROMPT_VERSION,
    chunk_prompt,
    final_prompt,
    system_prompt,
)
from studio_worker.ai.provider import LLMProvider
from studio_worker.ai.schemas import Candidate, ChunkAnalysis, FinalPlan, json_schema

TRIM_MARGIN = 0.3
MIN_INTRO_TRIM = 3.0
QA_EARLIEST_FRACTION = 0.6  # Q&A is only accepted in the last 40 % of the talk
_QUOTE = re.compile(r"[„\"“]([^„\"“”]{3,})[”\"“]")


@dataclass(frozen=True)
class EditorialInputs:
    transcript: dict[str, Any]
    main_duration: float
    language: str
    vocabulary: Sequence[str]
    instructions: str
    automatic: bool
    reel_min: float
    reel_max: float
    reels_count: int
    chunk_chars: int
    max_retries: int
    reel_mode: str = "sections"


@dataclass
class EditorialResult:
    decisions: list[dict[str, Any]] = field(default_factory=list)
    highlights: list[dict[str, Any]] = field(default_factory=list)
    chapters: list[dict[str, Any]] = field(default_factory=list)
    youtube: dict[str, Any] | None = None
    summaries: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    review_reasons: list[str] = field(default_factory=list)
    requests: list[dict[str, Any]] = field(default_factory=list)
    reel_diagnostics: dict[str, Any] = field(default_factory=dict)

    @property
    def review_required(self) -> bool:
        return bool(self.review_reasons)

    def provenance(self, provider: LLMProvider, parameters: dict[str, Any]) -> dict[str, Any]:
        return {
            "version": 1,
            "provider": provider.name,
            "model": provider.model,
            "prompt_version": PROMPT_VERSION,
            "parameters": parameters,
            "requests": self.requests,
            "warnings": self.warnings,
            "review_required": self.review_required,
            "review_reasons": self.review_reasons,
            "summaries": self.summaries,
            "reel_diagnostics": self.reel_diagnostics,
        }


def chunk_sentences(
    sentences: Sequence[dict[str, Any]], max_chars: int
) -> list[list[dict[str, Any]]]:
    chunks: list[list[dict[str, Any]]] = []
    current: list[dict[str, Any]] = []
    size = 0
    for sentence in sentences:
        length = len(sentence["text"]) + 24
        if current and size + length > max_chars:
            chunks.append(current)
            current, size = [], 0
        current.append(sentence)
        size += length
    if current:
        chunks.append(current)
    return chunks


def _normalize(text: str) -> str:
    return re.sub(r"\s+", " ", text.lower()).strip()


def banned_terms(text: str) -> list[str]:
    lowered = _normalize(text)
    return [term for term in BANNED_TERMS if re.search(rf"(?<!\w){re.escape(term)}(?!\w)", lowered)]


def slugify(text: str, fallback: str) -> str:
    ascii_text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii")
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_text.lower()).strip("-")[:60].strip("-")
    return slug or fallback


def _ask[Model: BaseModel](
    provider: LLMProvider,
    model: type[Model],
    *,
    system: str,
    user: str,
    purpose: str,
    retries: int,
    result: EditorialResult,
) -> Model | None:
    schema = json_schema(model)
    prompt = user
    problems: list[str] = []
    for attempt in range(retries + 1):
        generation = provider.generate_json(
            system=system, user=prompt, schema=schema, attempt=attempt
        )
        request: dict[str, Any] = {
            "purpose": purpose,
            "attempt": attempt + 1,
            "duration_ms": generation.duration_ms,
            "prompt_tokens": generation.prompt_tokens,
            "completion_tokens": generation.completion_tokens,
        }
        if generation.diagnostics:
            request["diagnostics"] = generation.diagnostics
        result.requests.append(request)
        if generation.problem is not None or generation.data is None:
            problems = [generation.problem or "not JSON"]
        else:
            try:
                return model.model_validate(generation.data)
            except ValidationError as error:
                # Field paths and error types only: never the model's text or input values.
                problems = sorted(
                    {
                        f"{'.'.join(str(p) for p in e['loc']) or 'root'} ({e['type']})"
                        for e in error.errors()
                    }
                )[:10]
        request["problems"] = problems
        prompt = (
            f"{user}\n\nYour previous answer did not match the schema (problems in: "
            f"{', '.join(problems)}). Answer again with JSON only."
        )
    result.warnings.append(
        f"{purpose}: no valid answer after {retries + 1} attempts "
        f"(last problems: {', '.join(problems)})"
    )
    return None


class _Transcript:
    def __init__(self, transcript: dict[str, Any]) -> None:
        self.sentences: list[dict[str, Any]] = transcript["sentences"]
        self.by_id = {s["id"]: s for s in self.sentences}
        self.order = {s["id"]: i for i, s in enumerate(self.sentences)}

    def text_between(self, first: str, last: str) -> str:
        return " ".join(s["text"] for s in self.sentences[self.order[first] : self.order[last] + 1])


def _fit_span(
    first: int, last: int, transcript: _Transcript, inputs: EditorialInputs
) -> tuple[int, int] | None:
    """Move whole-sentence boundaries until the span fits the reel length.

    A small model picks sensible passages but rarely hits the exact length. Too long:
    drop sentences from the end. Too short: add the following sentences (the preceding
    ones only at the end of the transcript), so the clip keeps the chosen opening.
    None when no span of whole sentences around the passage fits.
    """
    sentences = transcript.sentences

    def length(a: int, b: int) -> float:
        return float(sentences[b]["end"]) - float(sentences[a]["start"])

    while last > first and length(first, last) > inputs.reel_max:
        last -= 1
    while length(first, last) < inputs.reel_min:
        if last + 1 < len(sentences) and length(first, last + 1) <= inputs.reel_max:
            last += 1
        elif first > 0 and length(first - 1, last) <= inputs.reel_max:
            first -= 1
        else:
            break
    if inputs.reel_min <= length(first, last) <= inputs.reel_max:
        return first, last
    return None


def _check_candidate(
    candidate: Candidate, transcript: _Transcript, inputs: EditorialInputs
) -> tuple[Candidate | None, str | None]:
    """The candidate fitted to the reel length, or None and the reason it was dropped."""
    first, last = candidate.start_sentence, candidate.end_sentence
    if first not in transcript.by_id or last not in transcript.by_id:
        return None, "references unknown sentences"
    if transcript.order[last] < transcript.order[first]:
        return None, "ends before it starts"
    span = _fit_span(transcript.order[first], transcript.order[last], transcript, inputs)
    if span is None:
        duration = transcript.by_id[last]["end"] - transcript.by_id[first]["start"]
        return None, f"lasts {duration:.0f} s"
    first, last = transcript.sentences[span[0]]["id"], transcript.sentences[span[1]]["id"]
    if (first, last) != (candidate.start_sentence, candidate.end_sentence):
        candidate = candidate.model_copy(update={"start_sentence": first, "end_sentence": last})
    texts = (candidate.hook, candidate.title, candidate.why)
    if any(banned_terms(text) for text in texts):
        return None, "uses a banned term"
    spoken = _normalize(transcript.text_between(first, last))
    for text in texts:
        for quote in _QUOTE.findall(text):
            if _normalize(quote) not in spoken:
                return None, "quotes words that were not said"
    return candidate, None


def _overlap(a: tuple[float, float], b: tuple[float, float]) -> float:
    shorter = min(a[1] - a[0], b[1] - b[0])
    common = min(a[1], b[1]) - max(a[0], b[0])
    return common / shorter if shorter > 0 else 0.0


def run_editorial(inputs: EditorialInputs, provider: LLMProvider) -> EditorialResult:
    result = EditorialResult()
    transcript = _Transcript(inputs.transcript)
    if not transcript.sentences:
        result.review_reasons.append("the transcript has no sentences")
        return result
    system = system_prompt(inputs.language)
    candidates: list[tuple[Candidate, float, float]] = []
    chapter_starts: list[tuple[str, str]] = []
    talk_start: str | None = None
    qa_start: str | None = None

    chunks = chunk_sentences(transcript.sentences, inputs.chunk_chars)
    # Montage moments are short, independently understandable building blocks. The
    # final duration applies to their sum, never to the gaps between them.
    candidate_inputs = (
        replace(inputs, reel_min=min(5, inputs.reel_min), reel_max=min(15, inputs.reel_max))
        if inputs.reel_mode == "montage"
        else inputs
    )
    for index, chunk in enumerate(chunks):
        analysis = _ask(
            provider,
            ChunkAnalysis,
            system=system,
            user=chunk_prompt(
                chunk,
                vocabulary=inputs.vocabulary,
                instructions=inputs.instructions,
                reel_min=candidate_inputs.reel_min,
                reel_max=candidate_inputs.reel_max,
                montage=inputs.reel_mode == "montage",
            ),
            purpose=f"chunk {index + 1}/{len(chunks)}",
            retries=inputs.max_retries,
            result=result,
        )
        if analysis is None:
            result.review_reasons.append(
                f"part {index + 1} of the transcript could not be analysed"
            )
            continue
        chunk_ids = {s["id"] for s in chunk}
        result.summaries.append(analysis.summary)
        if index == 0 and analysis.talk_starts_at in chunk_ids:
            talk_start = analysis.talk_starts_at
        if analysis.qa_starts_at in chunk_ids and qa_start is None:
            moment = transcript.by_id[analysis.qa_starts_at]["start"]
            if moment >= inputs.main_duration * QA_EARLIEST_FRACTION:
                qa_start = analysis.qa_starts_at
            else:
                result.warnings.append("a Q&A start in the first 60 % of the talk was ignored")
        for proposed in analysis.candidates:
            candidate, problem = _check_candidate(proposed, transcript, candidate_inputs)
            if candidate is None:
                result.warnings.append(f"clip candidate dropped: {problem}")
                continue
            if candidate is not proposed:
                result.warnings.append("clip candidate adjusted to the reel length")
            start = transcript.by_id[candidate.start_sentence]["start"]
            end = transcript.by_id[candidate.end_sentence]["end"]
            if any(_overlap((start, end), (s, e)) > 0.5 for _, s, e in candidates):
                continue
            candidates.append((candidate, start, end))
        for chapter in analysis.chapters:
            if chapter.sentence in transcript.by_id and not banned_terms(chapter.title):
                chapter_starts.append((chapter.sentence, chapter.title))

    labelled = [(f"C{n:02d}", c, s, e) for n, (c, s, e) in enumerate(candidates, start=1)]
    plan = None
    # No final generation from empty evidence: it can only invent metadata.
    if result.summaries:
        plan = _ask(
            provider,
            FinalPlan,
            system=system,
            user=final_prompt(
                result.summaries,
                [
                    {"id": cid, "duration": round(e - s), "hook": c.hook, "title": c.title}
                    for cid, c, s, e in labelled
                ],
                [{"sentence": sid, "title": title} for sid, title in chapter_starts],
            ),
            purpose="final",
            retries=inputs.max_retries,
            result=result,
        )
    if plan is None:
        result.review_reasons.append("title, description and ranking could not be generated")

    _decisions(result, transcript, inputs, talk_start, qa_start)
    _highlights(result, labelled, plan, inputs)
    _chapters(result, transcript, plan, chapter_starts)
    if plan is not None:
        problems = banned_terms(f"{plan.title} {plan.description} {' '.join(plan.keywords)}")
        if problems:
            result.review_reasons.append(f"YouTube texts use banned terms: {', '.join(problems)}")
        result.youtube = {
            "version": 1,
            "title": plan.title.strip(),
            "description": plan.description.strip(),
            "keywords": list(dict.fromkeys(k.strip() for k in plan.keywords if k.strip()))[:15],
        }
    if inputs.reels_count > 0 and not result.highlights:
        result.review_reasons.append("no usable clip candidates")
    return result


def _decisions(
    result: EditorialResult,
    transcript: _Transcript,
    inputs: EditorialInputs,
    talk_start: str | None,
    qa_start: str | None,
) -> None:
    status = "approved" if inputs.automatic else "proposed"
    if talk_start is not None:
        end = transcript.by_id[talk_start]["start"] - TRIM_MARGIN
        if end >= MIN_INTRO_TRIM:
            result.decisions.append(
                {
                    "id": f"E{len(result.decisions) + 1:03d}",
                    "type": "trim",
                    "start": 0.0,
                    "end": round(end, 3),
                    "reason": "příprava před začátkem přednášky",
                    "source": "ai",
                    "status": status,
                }
            )
    if qa_start is not None:
        start = max(0.0, transcript.by_id[qa_start]["start"] - TRIM_MARGIN)
        if inputs.main_duration - start > 1.0:
            result.decisions.append(
                {
                    "id": f"E{len(result.decisions) + 1:03d}",
                    "type": "trim",
                    "start": round(start, 3),
                    "end": round(inputs.main_duration, 3),
                    "reason": "dotazy publika (Q&A do záznamu nedáváme)",
                    "source": "ai",
                    "status": status,
                }
            )


def _highlights(
    result: EditorialResult,
    labelled: list[tuple[str, Candidate, float, float]],
    plan: FinalPlan | None,
    inputs: EditorialInputs,
) -> None:
    order = {cid: rank for rank, cid in enumerate(plan.ranking)} if plan else {}
    ranked = sorted(labelled, key=lambda item: (order.get(item[0], len(order) + 1), item[2]))
    result.reel_diagnostics = {
        "mode": inputs.reel_mode,
        "requested_count": inputs.reels_count,
        "min_seconds": inputs.reel_min,
        "max_seconds": inputs.reel_max,
        "ranking": list(order),
        "candidates": [
            {"id": cid, "start": start, "end": end, "ranked": cid in order}
            for cid, _, start, end in ranked
        ],
    }
    if inputs.reel_mode == "montage":
        if any(cid not in order for cid, _, _, _ in ranked):
            result.review_reasons.append("montage ranking omitted validated candidates")
        _montages(result, ranked, inputs)
        return
    used: set[str] = set()
    for rank, (_cid, candidate, start, end) in enumerate(ranked):
        number = len(result.highlights) + 1
        slug = slugify(candidate.title, f"pasaz-{number}")
        while slug in used:
            slug = f"{slug[:55]}-{number}"
        used.add(slug)
        result.highlights.append(
            {
                "id": f"H{number:02d}",
                "slug": slug,
                "startSentenceId": candidate.start_sentence,
                "endSentenceId": candidate.end_sentence,
                "start": start,
                "end": end,
                "hook": candidate.hook.strip(),
                "title": candidate.title.strip(),
                "caption": candidate.why.strip()[:2200],
                "keywords": [k.strip() for k in candidate.keywords if k.strip()][:10],
                # The best ones are preselected in both modes; review lets people change it.
                "selected": rank < inputs.reels_count,
            }
        )


def _montages(
    result: EditorialResult,
    ranked: list[tuple[str, Candidate, float, float]],
    inputs: EditorialInputs,
) -> None:
    remaining = list(ranked)
    for number in range(1, inputs.reels_count + 1):
        parts: list[tuple[str, Candidate, float, float]] = []
        duration = 0.0
        available = sum(end - start for _, _, start, end in remaining)
        outputs_left = inputs.reels_count - number + 1
        budget = min(inputs.reel_max, available - inputs.reel_min * (outputs_left - 1))
        if available < inputs.reel_min * outputs_left:
            budget = inputs.reel_max
        # Bounded subset search in milliseconds: greedy packing can strand usable
        # moments (13+12 fits 25 s, whereas 13+10+7 fills a 30 s reel exactly).
        limit = math.floor(budget * 1000 + 1e-6)
        # Keep a duration table for each prefix ordered by source end. A new range
        # extends only the compatible prefix, so equal-duration alternatives with
        # different overlap constraints cannot erase a valid combination.
        ordered = sorted(enumerate(remaining), key=lambda item: (item[1][3], item[0]))
        ends = [item[3] for _, item in ordered]
        prefixes: list[dict[int, tuple[int, ...]]] = [{0: ()}]
        for position, (i, (_, _, start, end)) in enumerate(ordered):
            choices = prefixes[-1].copy()
            compatible = bisect_right(ends, start, hi=position)
            length = math.ceil((end - start) * 1000 - 1e-6)
            for total, indices in prefixes[compatible].items():
                target = total + length
                if target > limit:
                    continue
                chosen = tuple(sorted((*indices, i)))
                if target not in choices or chosen < choices[target]:
                    choices[target] = chosen
            prefixes.append(choices)
        choices = prefixes[-1]
        feasible = [
            total
            for total, indices in choices.items()
            if inputs.reel_min
            <= sum(remaining[j][3] - remaining[j][2] for j in indices)
            <= min(budget, inputs.reel_max)
        ]
        best_total = max(feasible, default=0)
        parts = [remaining[i] for i in choices[best_total]]
        duration = sum(end - start for _, _, start, end in parts)
        if duration < inputs.reel_min:
            if number <= inputs.reels_count:
                result.review_reasons.append("not enough strong moments for the requested montages")
            break
        remaining = [item for item in remaining if item not in parts]
        best = parts[0][1]
        parts.sort(key=lambda item: item[2])
        segments = [
            {
                "startSentenceId": c.start_sentence,
                "endSentenceId": c.end_sentence,
                "start": start,
                "end": end,
            }
            for _, c, start, end in parts
        ]
        result.highlights.append(
            {
                "id": f"H{number:02d}",
                "slug": f"{slugify(best.title, 'vyber')}-{number}",
                "startSentenceId": segments[0]["startSentenceId"],
                "endSentenceId": segments[-1]["endSentenceId"],
                "start": segments[0]["start"],
                "end": segments[-1]["end"],
                "segments": segments,
                "hook": best.hook.strip(),
                "title": best.title.strip(),
                "caption": best.why.strip(),
                "keywords": list(dict.fromkeys(k for _, c, _, _ in parts for k in c.keywords))[:10],
                "selected": True,
            }
        )


def _chapters(
    result: EditorialResult,
    transcript: _Transcript,
    plan: FinalPlan | None,
    proposals: list[tuple[str, str]],
) -> None:
    picked = [(c.sentence, c.title) for c in plan.chapters] if plan else proposals
    seen: set[str] = set()
    chapters: list[dict[str, Any]] = []
    for sentence, title in sorted(
        ((s, t) for s, t in picked if s in transcript.by_id),
        key=lambda item: transcript.order[item[0]],
    ):
        if sentence in seen or banned_terms(title):
            continue
        seen.add(sentence)
        chapters.append({"start": transcript.by_id[sentence]["start"], "title": title.strip()})
    result.chapters = chapters
