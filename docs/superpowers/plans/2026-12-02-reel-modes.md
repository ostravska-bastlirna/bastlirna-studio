# Reel modes and subtitle revision implementation plan

**Goal:** Default new recordings to one montage of the best short moments; retain configurable standalone thematic clips and allow subtitle corrections after rendering.

**Architecture:** Optional recording reel settings preserve legacy behavior when absent. Highlights gain validated noncontiguous sentence ranges. Python renders these ranges and joins video with clean, sample-contiguous audio. SQLite stores subtitle tracks and edits, and reopening previews forces human review without rerunning AI.

**Tech stack:** Zod, Next.js/React, SQLite, Python/Pydantic, FFmpeg.

**Spec:** User request in this chat, 2026-12-02.

## Constraints and review focus

- Generated contracts and migrations are regenerated through their scripts, never hand edited.
- Legacy recordings remain standalone sections; the new form explicitly submits montage/count=1.
- Montage duration is the sum of its ranges, not the span between first and last.
- Each range uses real whole sentences; reject overlap, unknown IDs and invalid total length.
- Subtitle edits retain timing and survive preview rerenders; stale edits must not attach to changed cuts.
- Reject editing during active processing; completed revisions return to manual review.
- No production deployment. Existing UI tokens and brand styling only.

## Tasks

- [x] Contracts/form: test optional reel settings and montage ranges, then implement the two modes and count 1–10. Regenerate schemas/Python models.
- [x] AI: test distant short passages becoming one bounded montage, multiple outputs, insufficient/invalid spans and unchanged legacy behavior. Implement mode-aware candidate selection.
- [x] Rendering: test real noncontiguous picture/audio concatenation and subtitle timing. Implement montage output and per-part synchronization checks.
- [x] Revision: test subtitle validation, persistence, lifecycle transitions, no active-job mutation and preserved selection. Add migration, subtitle track storage, authenticated edit actions, and review controls.
- [x] UI and verification: test clear export counts, montage segment display, form defaults and revision controls. Run affected TS/Python tests, lint/type checks and inspect the UI when available.

## Execution notes

Implementing inline as authorized by the feature request. No separate approval checkpoint or deployment. Scope is text corrections with retained timing; a general timeline editor is out of scope.

Validation: 86 contract tests, 59 DB tests, 107 web tests; 241 non-integration/non-slow worker tests plus targeted cleanup-revision, cue timing, real FULL montage audio gate and subset-selection regressions. Ruff/mypy and TypeScript checks pass. Browser verified default montage/count=1 persistence and saving captions into a manual revision. Integration/slow tests requiring external services were excluded. Production was not changed.

Ruling: completed workspaces are normally deleted, so completed revisions restart media preparation from ingest and restore checksum-verified transcript/editorial artifacts from object storage. AI runs again only when changing mode/count. Subtitle cues are wrapped independently; bounded millisecond subset selection avoids greedy packing and frame-rounding failures.
