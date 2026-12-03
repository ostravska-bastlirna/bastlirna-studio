# Overview and Gallery Implementation Plan

> **For agentic workers:** Use executing-plans to implement this plan task-by-task.

**Goal:** Show disk capacity and Studio usage before recordings, and provide a searchable, paginated gallery of finalized outputs with playback.

**Architecture:** Read filesystem capacity for the database volume in the web server; read Studio artifact totals and recording counts from SQLite. Keep disk-wide use distinct from Studio's indexed objects. Gallery reads all completed recordings with available final artifacts, six recordings per page, reusing the authenticated artifact endpoint and shared video player.

**Tech Stack:** Next.js, TypeScript, SQLite/better-sqlite3, Node statfs, next-intl, existing Tailwind tokens.

**Spec:** Current owner request in chat; AGENTS.md; docs/brand.md.

## Global Constraints

- IBM Plex Mono only, radius 0, no shadows, gradients or green. Reuse existing tokens.
- Authenticate both pages; no public media links or web-side FFmpeg.
- No production deployment or changes to shared host services.
- Preserve the prior local changes.

## Review Focus

- Capacity belongs to the application's disk, not a possibly remote object store.
- Missing capacity is displayed as unavailable, never as zero or unlimited.
- Aggregate counts and gallery include older recordings beyond the recent-list limit.
- Exclude obsolete artifacts, originals, working previews and incomplete recordings from gallery.
- Search parameters remain bound SQL values; media and downloads stay authenticated.

## Tasks

- [x] Add failing SQLite tests for global summary totals and gallery eligibility/search/pagination, then implement the queries.
- [x] Add disk-capacity tests including missing paths and reserved blocks, then implement the reader.
- [x] Build the overview panel above recordings with disk data, storage totals, queue counts and worker state; refresh every 30 seconds when visible.
- [x] Build authenticated /gallery with search, pagination, media previews and folded download lists; add mobile and desktop navigation.
- [x] Run affected tests, typechecks and lint; inspect desktop/mobile UI; request review and resolve findings.

## Verification and rulings

- Ruling: show the database filesystem's capacity as the application disk, with an explicit distinction from media/object-store capacity. No S3 quota is inferred.
- Browser verification found a server/client boundary error in the existing byte formatter; moved the unchanged formatter to a shared module and verified the repaired page.
- Review found SQLite's ASCII-only case folding and gallery ZIPs including previews. Added Unicode normalization and a final-only ZIP option with regression tests.
- Disk display uses one decimal place without rounding remaining space to 100% occupied.
- Full web and DB suites: 134 + 69 passed. Both TypeScript checks, ESLint and formatting passed.
- Browser: overview precedes recordings; native metadata displays actual sample frames; video plays via the authenticated range endpoint. Search/empty state and 390 px layouts verified. IAB rejects native fullscreen; the existing direct-video fallback was displayed.
- No production deployment. Temporary demo data and servers are separate from the user's data.
