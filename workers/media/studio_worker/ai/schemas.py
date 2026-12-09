"""Shapes the model must answer with. The same models produce the JSON Schema sent as
Ollama's `format` and validate the reply, so the constraint and the check never drift."""

from __future__ import annotations

from typing import Annotated, Any

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field

SentenceId = Annotated[str, Field(pattern=r"^S[0-9]{4,}$")]
CandidateId = Annotated[str, Field(pattern=r"^C[0-9]{2,}$")]
ShortText = Annotated[str, Field(min_length=1, max_length=100)]


def _cap(limit: int) -> BeforeValidator:
    """Keep the first `limit` items of an over-long list.

    The schema sent to the model still says maxItems; a small model that lists one
    item too many should lose the surplus, not the whole answer. Item validation and
    the transcript checks still apply to what is kept.
    """
    return BeforeValidator(lambda value: value[:limit] if isinstance(value, list) else value)


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Candidate(_Strict):
    start_sentence: SentenceId
    end_sentence: SentenceId
    hook: Annotated[str, Field(min_length=1, max_length=200)]
    title: ShortText
    why: Annotated[str, Field(max_length=300)]
    # Optional: keywords only enrich the caption, so a missing list is not worth a retry.
    keywords: Annotated[
        list[Annotated[str, Field(min_length=1, max_length=40)]], Field(max_length=5), _cap(5)
    ] = Field(default_factory=list)


class ChapterStart(_Strict):
    sentence: SentenceId
    title: ShortText


class ChunkAnalysis(_Strict):
    summary: Annotated[str, Field(max_length=1500)]
    talk_starts_at: SentenceId | None
    qa_starts_at: SentenceId | None
    candidates: Annotated[list[Candidate], Field(max_length=6), _cap(6)]
    chapters: Annotated[list[ChapterStart], Field(max_length=6), _cap(6)]


class FinalPlan(_Strict):
    title: ShortText
    description: Annotated[str, Field(min_length=1, max_length=3000)]
    keywords: Annotated[
        list[Annotated[str, Field(min_length=1, max_length=30)]], Field(max_length=15), _cap(15)
    ]
    ranking: Annotated[list[CandidateId], Field(max_length=30), _cap(30)]
    chapters: Annotated[list[ChapterStart], Field(max_length=15), _cap(15)]


def json_schema(model: type[BaseModel]) -> dict[str, Any]:
    return model.model_json_schema()
