# Speech cleanup and audio joins implementation plan

**Goal:** Remove more empty/hesitation time, avoid audio clicks at cuts and move reel subtitles lower.
**Spec:** User request in this chat, 2026-12-03.
**Architecture:** Word timestamps drive conservative pause and explicit filler detection. The same cleanup feeds lecture edit decisions and actual reel source ranges, preserving meaningful words, human keep/rejected-auto decisions and the manual timeline mapping. Audio joins get short fades without overlap or timestamp shifts. Existing graphics tokens stay unchanged.

- [x] Add failing tests for shorter pauses, leading/trailing silence, fillers versus meaningful words, protected ranges, and cleanup actually used by reels.
- [x] Implement shared cleanup with bounded reel segment count. Preserve empty/uncertain transcripts and reject clips with no remaining speech.
- [x] Reproduce hard-splice clicks on synthetic audio; share duration-preserving fades between lecture, montage and standalone reel paths, then verify PCM samples/duration.
- [x] Move subtitle baselines lower in both reel layouts, update documented owner direction and inspect representative graphics frames.
- [x] Run focused real render and existing worker checks; independent review; no production actions.

Rulings: implement in the existing dirty workspace to preserve all earlier requests; no deployment/commits; do not remove ambiguous lexical words such as “a”, “ahoj”, “aha” or “prostě”. Detection is timestamp/transcript based and cannot catch fillers the recognizer omitted inside a word timestamp.


## Verification

- Synthetic DC discontinuity reproduced the click as a 1.036 normalized sample jump. The new shared splice path passed a <0.02 jump check with exactly 19,200 output samples (0.4 s at 48 kHz), preserving the center of each kept segment.
- 64 focused worker tests passed, including cleanup edge/filler/protection cases, lecture edit-plan persistence, existing AI/contract/branding tests and the audio sample test.
- 15 existing timeline/montage/audio-related render tests passed. Two additional real pipeline tests passed: manual edits followed by automatic cleanup produce identical preview/final source ranges and duration; automatic lecture processing completes with leading/trailing and between-word dead time removed.
- Web suite: 149 tests passed, including displayed cleaned duration/source ranges. TypeScript, mypy, Ruff, ESLint, formatting and git diff checks passed for the changes.
- Rendered camera-only and screen/camera graphics frames with IBM Plex Mono. Caption centers are at y=1360 and y=1120; the camera-only caption box ends at y=1436, before the speaker card at y=1440.
- Independent review found no actionable issues. No production deployment or existing recording rerender was performed.
- Verification was scoped; no claim that the entire worker suite was run in this task.
