# Reel timeline implementation plan

> **For agentic workers:** Implement inline using test-driven development, then request an independent review.

**Goal:** In Moje kontrola, watch and scrub each reel, mark unwanted time ranges, undo marks and regenerate the reel without those ranges.

**Architecture:** Keep original AI highlights intact. Store validated retained source ranges separately, together with a source signature. Preview rows expose the actual rendered source ranges so edits are interpreted against the video the organizer watched. An authenticated action validates the preview version, maps exclusions from reel time to source time, stores the cut and starts the existing revision workflow. Both preview and final render use the same cut. A reset restores the original candidate.

**Tech Stack:** React, existing Tailwind tokens, Zod, SQLite migrations, Python worker and FFmpeg through StageContext.

**Spec:** User request in this chat, 2026-12-03: interactive reel timeline in Moje kontrola, mark disliked video passages and rerender.

## Global constraints

- Preserve the uncommitted optional-duration feature from the preceding request.
- Existing approved brand tokens, IBM Plex Mono, radius 0, no shadows or gradients; meaning uses text and color.
- Web never processes media. No production deployment or shared-host actions.
- All queue mutations use immediate transactions; authenticate server actions and reject active processing.
- Preserve original media and AI selections; edits are reversible. Do not rerun AI for timeline changes.
- A manual cut may shorten the original duration target. Exclude only speech; the final logo card stays.
- After timeline changes, captions are regenerated from the transcript; explain this before submission.

## Review focus

- Stale preview submissions fail instead of cutting a different version.
- Exclusions that span montage jumps map to the correct source ranges.
- Empty, nonfinite, reversed, outside-video or all-video exclusions cannot create an invalid reel.
- Repeated cuts and restoring the original remain possible after rerender and workspace cleanup.
- Source changes invalidate old edits; preview and final render use identical ranges.

### Task 1: Validated timeline and persistence

**Files:** packages/contracts/src/highlight.ts; packages/db/src/reel-timeline.ts; packages/db/src/highlights.ts; packages/db/migrations/0007_reel_timeline.sql; packages/db/src/__tests__/reel-timeline.test.ts.

**Interfaces:** SourceRange {start:number,end:number}; saveReelTimeline(db,recordingId,highlightId,previewArtifactId,excludedRanges,actor); resetReelTimeline with the same preview guard. HighlightView gains playbackSegments.

- [x] Write failing tests for montage offset mapping, multiple/overlapping ranges, invalid input, minimum remaining duration, stale preview and transactional revision/reset.
- [x] Implement shared range mapping and stored cut signatures, migration and authenticated actions.
- [x] Generate embedded migrations. Run db and contract tests and type checking.

### Task 2: Worker render integration

**Files:** workers/media/studio_worker/jobs/reel_timeline.py; pipeline/reels.py; jobs/highlights.py; jobs/db.py; tests/pipeline/test_reel_timeline.py.

**Interfaces:** apply_timeline(conn, recording_id, highlight) returns effective highlight; rendered source ranges are persisted alongside the original candidate.

- [x] Write failing tests for applying stored ranges to original highlights, unchanged originals, stale signatures and repeated/reset edits.
- [x] Apply edits consistently to previews and final reels; persist frame-rounded playback ranges; invalidate cuts when source changes and reset captions on cut changes.
- [x] Run focused Python tests and one real media render validating resulting duration and source/audio mapping.

### Task 3: Interactive review editor

**Files:** apps/web/src/components/processing/reel-timeline.tsx; reel-picker.tsx; actions.ts; messages/cs.json; component/action tests.

**Interfaces:** ReelTimeline takes recording/highlight IDs, preview artifact ID and actual playback source ranges. A video ref drives scrubber, playhead and in/out controls. Marked ranges remain local until explicit submission.

- [x] Add failing tests for review availability and submission validation.
- [x] Build responsive player/timeline, clickable passage boundaries, accessible scrubber and range controls, marked-range list with undo, rerender/reset buttons and pending/error states.
- [x] Verify keyboard and mouse interaction in a local browser if available, run TypeScript suites, lint, formatting, worker checks and independent review.

## Execution notes

The user requested implementation; proceed inline without a separate plan approval. Keep the existing workspace to preserve the preceding uncommitted feature. No commits or deployment are part of this request.


## Verification results

- Contracts: 96 tests passed. DB: 84 tests passed. Web: 148 tests passed.
- Browser (local isolated SQLite database and synthetic range-capable video): playback, passage selection and seek, keyboard scrubbing, undo, cross-passage exclusion, mobile overflow, authenticated save and original-cut reset passed. Database assertions confirmed correct retained source ranges and revision without rerunning AI.
- Final focused Python run: 61 tests passed, including the empty-proposal regression.
- Real worker test rendered the saved cut into both preview and final MP4 with equal duration and source/audio offsets.
- Independent review found a partial-preview-batch hazard. Fixed by requiring the previews stage to be succeeded, on both server and UI; regression test covers failure with a still-available artifact. Reviewer confirmed resolution.
- Broader worker run was interrupted after 94 passes and a failure in `test_highlights_stage_fails_without_any_candidate`. That failure was caused by the preceding optional-duration change looking up recording settings even for an empty candidate list. Fixed by validating empty proposals and reporting `no_highlights` before the settings lookup; reverified in the focused final run.
- Integration, real Ollama and provider HTTP tests were excluded from the broader local run because of known sandbox/network restrictions from the preceding task. Do not claim a green complete worker suite.
- No production actions or deployment.
