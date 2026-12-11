# Development Log & AI Handoff

## 2026-11-27 — Change Graph Typecheck, Lint & Test Fixes

### Git State
- Branch: `dev` (`ahead 13` vs `origin/dev`).
- Uncommitted feature in working tree: **Project Change Graph** (`experimental.vcs.history`, `experimental.vcs.commit`, and UI under `packages/app/src/session/change-graph/`).
- All changes remain uncommitted in the working tree for review or further edits.

### Changes Made
1. **Fixed TypeScript errors (10 → 0) in `packages/app/src/session/change-graph/page.tsx`**
   - Extracted `const activityKey = createMemo(() => ({ sessionID: activitySession(), cursor: activityPages().at(-1) }))` before passing `key: activityKey` to `createExtensionLoad(...)`, resolving `K` inference (`unknown` → `{ sessionID: string; cursor: ActivityCursor | undefined }`).
2. **Fixed `oxlint` warnings (148 → 0) across changed files**
   - Ran `oxlint --fix` on:
     - `packages/app/src/session/change-graph/*`
     - `packages/app/smoke/change-graph.ts`
     - `packages/app/smoke/verification.ts`
     - `packages/app/src/session/screen.tsx`
     - `packages/app/src/session/composer/region.tsx`
   - Replaced runtime `typeof` narrowing (`anti-slop(no-runtime-typeof)`) in `packages/app/src/session/change-graph/activity.ts` with Effect `Schema.decodeUnknownOption` decoders (`decodeString`, `decodeNumber`, `decodeFileChange`, `decodeInstruction`) and typed helpers `asString` / `asNumber` accepting `JsonValue | undefined`.
   - Replaced conditional spread (`anti-slop(no-conditional-empty-object-spread)`) in `packages/app/src/session/change-graph/activity.test.ts` (`shell()` helper) with `Object.fromEntries(entries)` to satisfy both `oxlint` (`no-known-value-widening`) and strict `JsonValue` typing.
3. **Added unit tests & documentation**
   - Added `packages/app/src/session/change-graph/layout.test.ts` covering merge-commit lane allocation, distant parent rail routing, task-to-commit column alignment, colliding task column shift, expanded operation layout, and non-git mode (`git: false`).
   - Documented `bun run test:desktop-change-graph` in `packages/desktop/README.md`.

### Verified Checks
- `.\node_modules\.bin\oxlint.exe` on all 13 changed/new TS/TSX files → `Found 0 warnings and 0 errors.`
- `bun --cwd packages/app typecheck` → `✓ No type errors in 2,543 files`
- `bun --cwd packages/server typecheck` & `bun --cwd packages/core typecheck` → passed (0 errors)
- `packages/app` unit tests (`activity.test.ts`, `layout.test.ts`) → `21 pass, 0 fail`
- `packages/server` test (`test/vcs.test.ts`, with `NO_PROXY=localhost,127.0.0.1,::1`) → `8 pass, 1 skip, 0 fail`
- `packages/protocol` test (`test/experimental-identifiers.test.ts`) → `1 pass, 0 fail`

### Environment & Repo Constraints for Next Agent
- Bundled tools on this Windows host: `tmp/tools/bun.exe` and `tmp/tools/node/node-v24.18.0-win-x64`.
- Set `NO_PROXY=localhost,127.0.0.1,::1` when running local HTTP server tests (otherwise local loopback requests hit the host proxy and return `502`).
- Do NOT run `bun test` from repo root (`do-not-run-tests-from-root`); run tests inside package directories.
- Do NOT edit `packages/client/src/*/generated/*` by hand; regenerate via `bun run generate` from `packages/client` after changing `packages/protocol` or `packages/server` `HttpApi`.
- Known untouched script issue: `bun run lint:changed` fails on Windows at `script/lint-changed.ts:46` (`JSON.parse` on empty `bunx oxlint --format json` output); invoke `.\node_modules\.bin\oxlint.exe` directly or fix `script/lint-changed.ts`.

### Remaining / Next Steps
- Run desktop E2E smoke test: `bun run test:desktop-change-graph` (requires display/Electron) to visually inspect the updated `change-graph.png` screenshot.
- Optional: fix `script/lint-changed.ts` on Windows.
- Optional: add write/action capabilities to Change Graph (commit-to-commit diff, Git actions from nodes, multi-session merged view).
- Commit the working tree changes once ready (note: exclude or remove `DEVLOG.md` before committing if you do not want it tracked in git).

## 2026-11-27 (Update) — Change Graph Visual & UX Overhaul

### Improvements Made
1. **Layout & Graph Readability (`packages/app/src/session/change-graph/layout.ts`)**
   - Enlarged cards from `172×64` to `216×84` (`columnWidth: 264`, `rowHeight: 114`) so 2-line titles never clip descenders (`p`/`y`/`g`).
   - Added per-lane color indexing (`lane`), commit metadata (`shortHash`, `branches`, `isMerge`), task metadata (`opCount`, `fileCount`, `expanded`), operation `status`, and a horizontal swimlane `dividerY` separating Git History from AI Session Activity.
   - Upgraded distant merge-parent rails from sharp 90° bends to smooth quadratic rounded corners (`Q`).
2. **Interactive Canvas & Node Cards (`packages/app/src/session/change-graph/page.tsx`)**
   - Added **drag-to-pan** on canvas background, **Ctrl/Cmd + Wheel zoom**, and **one-click Reset 100%** zoom readout.
   - Added **search/filter bar** in the toolbar that highlights matching commits/branches/tasks/operations and dims non-matching nodes with a live match count.
   - Added **hover edge highlighting** (hovering any node highlights its connected edges).
   - Redesigned node cards with colored left accent bars, branch pill badges, merge tags, expandable task operation count indicators (`N ▸/▾`), and error-state highlighting on failed operations.
3. **Polished Inspector & Colorized Diff Viewer (`packages/app/src/session/change-graph/page.tsx` & `page.css`)**
   - Added `PatchView` rendering unified diffs with semantic colors (`+` green, `-` red, `@@` blue hunk headers, muted meta lines).
   - Styled file change accordions with custom rotating chevrons, colored status pills (`Added`/`Modified`/`Deleted`), and green/red `+N` / `−N` counters.
   - Added one-click **Copy** button for commit hashes, clickable chip badges for parent commits, and card-style linked task/commit rows.
   - Added matching English & Chinese i18n keys in `packages/app/src/runtime/i18n/en.ts` and `zh.ts`.

### Verified Checks
- `.\node_modules\.bin\oxlint.exe packages/app/src/session/change-graph` → `Found 0 warnings and 0 errors.`
- `bun --cwd packages/app typecheck` → `✓ No type errors in 2,543 files`
- `activity.test.ts` + `layout.test.ts` → `21 pass, 0 fail`


## 2026-11-28 — Wrapped Up GPT Force-Graph & UX Polish

### Commits Landed
- `7a4eaa5` `test(desktop): capture change graph screenshots via CDP and document smoke test` — committed GPT's pending CDP screenshot helper in `packages/app/smoke/change-graph.ts` and `packages/desktop/README.md`.
- `feat(app): add task sequence edges, timeline view, and richer graph labels` — addressed 4 UX gaps in the force-directed Change Graph:
  1. **Task sequence edges (`layout.ts`, `force.ts`, `network.css`)**: Added `type: "sequence"` chronological edges between consecutive AI tasks so non-Git / tool-less sessions stay connected instead of floating as isolated dots.
  2. **Higher node information density (`layout.ts`, `network.tsx`, `network.css`)**: Added `time`, `order` (`#1`, `#2`, …), and `author` metadata on `GraphNode`; upgraded SVG node labels to two-line `<tspan>` labels (title + muted sublabel showing `#N · HH:MM · N ops · N files` for tasks, `shortHash · HH:MM` for commits, `kind · N files` for operations); added subtle 24px dot-grid texture on `.cg-network-stage`.
  3. **Dual view switcher (`timeline.tsx`, `timeline.css`, `page.tsx`, `page.css`, `en.ts`, `zh.ts`)**: Added a segmented `Network` / `Timeline` (`关系网` / `时间线`) toggle in the toolbar (defaulting to `Network` for full E2E compatibility). `ChangeTimeline` renders structured vertical Git History + AI Session Activity rails with inline expandable operations, search dimming, and synced Inspector selection.
  4. **AI Reply whitespace fix (`page.tsx`)**: Trimmed `task().response` and `task().title` before rendering inside `.cg-prose` to eliminate leading blank space.

### Verified Checks
- `.\node_modules\.bin\oxlint.exe packages/app/src/session/change-graph` → `Found 0 warnings and 0 errors.`
- `bun --cwd packages/app typecheck` → `✓ No type errors in 2,547 files`
- `activity.test.ts` + `layout.test.ts` → `23 pass, 0 fail`

## 2026-11-28 (Update) — Side-by-Side Docked Change Graph

### Commit Landed
- `feat(app): dock change graph beside the session chat with resize and fullscreen toggle`
  - **Side-by-side default on desktop (`packages/app/src/session/screen.tsx`)**: Opening Change Graph now docks beside the main AI chat panel on the right (default `560px`, resizable via horizontal `ResizeHandle` from `380px` up to `72%` of window width), keeping the AI chat active and interactive (`conversationVisible` remains true, no `inert`/`invisible`).
  - **Dock / Fullscreen toggle (`screen.tsx`, `page.tsx`, `page.css`, `en.ts`, `zh.ts`)**: Added `layout` URL param (`full` vs side-docked) and a header button (`全屏展开` / `靠边分屏` — `Full screen` / `Dock to side`) to switch modes at any time. Clicking the composer `Project change graph` pill again toggles it closed.
  - **Live session sync (`page.tsx`)**: Watching `session.data.info()?.time.updated` automatically invalidates and refreshes the Change Graph activity when the current session updates while docked side-by-side.
  - Mobile (`!isDesktop()`) continues to open Change Graph as a full-screen overlay.

## 2026-11-29 — Verified & Committed ChatGPT's Live Refresh, Dock Clamping & Dev Speedups

### Commits Landed
- `perf(desktop): speed up dev launcher startup and single-pass Git branch history`
  - `Start-FreeCode-Dev.cmd`, `packages/desktop/script/dev.ts`, `packages/desktop/script/utils.ts`: invoke `script/dev.ts` directly, skip sourcemaps in local web UI builds unless Sentry upload env vars are set, and lazy-import `effect` only when needed.
  - `packages/core/src/git.ts`: read checked-out HEAD branch + all local branch tips in a single `git for-each-ref` call, falling back to `head`/`branch` only for detached HEAD or unborn branches.
- `feat(app): auto-refresh live commits and clamp docked change graph width`
  - `packages/app/src/settings/extension-load.tsx`: expose `pending()`.
  - `packages/app/src/session/screen.tsx`: measure split container via `createElementSize` to clamp docked Change Graph width (`graphMax`), preserve `preferredGraphWidth`, and auto-fallback to full screen when the window is too narrow to dock.
  - `packages/app/src/session/change-graph/page.tsx` & `network.tsx`: poll Git history for live commits while open without resetting the force simulation or active selection when topology is unchanged; refresh working-tree diffs when `head` advances.
  - `packages/app/smoke/change-graph.ts`: added `checkDockResize` (1600px → 900px → 1600px width clamping & chat editability) and live commit auto-appearance assertions.

### Verified Checks
- `.\node_modules\.bin\oxlint.exe` on all 9 changed files → `Found 0 warnings and 0 errors.`
- `typecheck` on `packages/app`, `packages/core`, `packages/desktop` → 0 errors.
- Unit tests: `packages/app` (`activity.test.ts`, `layout.test.ts`) → `23 pass, 0 fail`; `packages/server/test/vcs.test.ts` → `8 pass, 1 skip, 0 fail`.
- Desktop E2E smoke test (`bun run test:desktop-change-graph`) → **PASSED** (`900px window: chat 416px, graph 484px`; `New commit appeared without refresh after 3516ms`; `Graph camera and node drag passed`).

## 2026-11-29 (Update) — Harness Performance & Memory Optimization

### Commit Landed
- `perf(app): cut per-frame graph GC, add polling backoff, and skip web UI build in smoke runs`
  1. **Desktop smoke & dev memory (`packages/desktop/script/dev.ts`, `packages/app/smoke/verification.ts`)**: Added `OPENCODE_DESKTOP_SKIP_WEB_UI=1` support to skip spawning the background Vite production build of `packages/app` (saves ~1–2 GB peak RAM and 15–30s CPU/disk contention during startup), enabled automatically in `smoke/verification.ts`.
  2. **Zero-GC spatial hash in physics loop (`packages/app/src/session/change-graph/force.ts`)**: Replaced per-tick nested `Map<number, Map<number, Point[]>>` allocations with a single reused flat `Map<number, Point[]>` + bucket array pool (`cellKey(x, y)`).
  3. **Reduced per-frame DOM churn (`packages/app/src/session/change-graph/network.tsx`)**: Replaced `text.querySelectorAll("tspan")` with direct `text.children` iteration and skipped redundant `setAttribute` writes when rounded screen coordinates are unchanged.
  4. **Cheaper Git diffing & adaptive polling backoff (`packages/app/src/session/change-graph/page.tsx`)**: Replaced double `JSON.stringify` equality with structural `sameHistory(prev, next)`, and changed background Git polling from a fixed 5s loop to adaptive backoff (`5s → 15s → 30s` when idle, resetting immediately on `vcs.branch.updated`, `session.idle`, window `focus`, or any history change).

### Verified Checks
- `.\node_modules\.bin\oxlint.exe` on all 5 changed files → `Found 0 warnings and 0 errors.`
- `typecheck` on `packages/app` & `packages/desktop` → 0 errors.
- Unit tests (`activity.test.ts`, `layout.test.ts`) → `23 pass, 0 fail`.

## 2026-11-29 (Update 2) — Zero-Behavior-Change Performance & Memory Optimizations

### Commit Landed
- `perf(desktop): skip dev web-ui build, cache icons, prune smoke artifacts, and dedupe Git history`
  1. **Launcher default (`Start-FreeCode-Dev.cmd`)**: Defaults `OPENCODE_DESKTOP_SKIP_WEB_UI=1` when unset, avoiding the ~1–2 GB background Vite production build on local desktop launches (override with `OPENCODE_DESKTOP_SKIP_WEB_UI=0` if pairing a remote device).
  2. **Icon copy stamp (`packages/desktop/script/copy-icons.ts`, `dev.ts`)**: Writes `resources/icons/.channel` and skips respawning `copy-icons.ts` when icons for the current channel are already present.
  3. **Smoke artifact pruning (`packages/app/smoke/verification.ts`)**: Automatically keeps the 3 newest `tmp/desktop-verify-*` directories and removes older ones on startup.
  4. **In-flight Git history deduplication (`packages/core/src/git.ts`)**: Coalesces concurrent identical `Git.history.list` calls via `Effect.cached` + `Effect.ensuring` without caching stale results.
  5. **Lighter SVG attribute updates (`packages/app/src/session/change-graph/network.tsx`)**: Skips unchanged `transform` / `x1/y1/x2/y2` / `visibility` DOM writes and paints labels every 2nd physics tick while moving (always painting on settle, pan/zoom, hover, and select).

### Verified Checks
- `.\node_modules\.bin\oxlint.exe` on all 5 changed TS/TSX files → `Found 0 warnings and 0 errors.`
- `typecheck` on `packages/core`, `packages/app`, `packages/desktop` → 0 errors.
- Unit tests: `packages/app` (`activity.test.ts`, `layout.test.ts`) → `23 pass, 0 fail`; `packages/server/test/vcs.test.ts` → `8 pass, 1 skip, 0 fail`.

## 2026-11-29 (Update 3) — Spatial-Grid Label Collision & Full E2E Regression

### Commit Landed
- `perf(app): use pooled spatial grid for change graph label collision`
  - `packages/app/src/session/change-graph/network.tsx`: Replaced `O(labels × nodes)` dot-overlap scan inside `paintLabels()` with a reused 96px spatial hash grid + bucket array pool (`dotGrid`, `dotPool`, `placed`, `visible`), cutting per-frame allocations and scaling cleanly to large graphs without changing visual output.

### Verified Checks
- `.\node_modules\.bin\oxlint.exe packages/app/src/session/change-graph/network.tsx` → `Found 0 warnings and 0 errors.`
- `bun --cwd packages/app typecheck` → `✓ No type errors in 2,547 files`
- Unit tests (`activity.test.ts`, `layout.test.ts`) → `23 pass, 0 fail`
- Desktop E2E smoke test (`bun run test:desktop-change-graph`) → **PASSED** (`900px window: chat 416px, graph 484px`; `New commit appeared without refresh after 3514ms`; `Graph camera and node drag passed`; old `tmp/desktop-verify-*` directories automatically pruned).

## 2026-12-11 — Shared skill folders across projects

### Changes

- Feature commit `eea7677` adds **Add skill folder** under **Settings → Extensions → Skills**. Choose a folder containing entries such as `code-review/SKILL.md` once. Projects on the same server can then select `@code-review` in the composer alongside their existing skills.
- The server stores folder registrations in its global configuration and uses the existing skill scanner to pick up edits. Opening a project or switching Git worktrees keeps the same registrations. Removing a registration leaves the skill files on disk.
- Fixed a startup race by subscribing to configuration changes before the first skill scan. This covers a folder registered while a worktree is opening.

### Verified checks

- From `packages/core`, `bun test test/config/skill-folders.test.ts test/config/skill.test.ts` passed all 13 tests with 52 assertions. Coverage includes duplicate registration, preserving JSONC comments and other skill sources, and rejecting malformed configuration.
- Type checks passed in `packages/app`, `packages/core`, and `packages/server`.
- In an isolated Electron development session, two concurrent API requests registered the same folder once. Both Git worktrees retained their existing skills, discovered the shared skill, and picked up an edit to its `SKILL.md`.
- After restarting the desktop app and its server, the registration persisted and the edited skill could still be loaded. Removing the folder from the desktop Skills tab removed the skill from both worktrees. The project's own skill and the shared file on disk were both preserved.

## 2026-12-11 — Select a skill folder from the session composer

- The **Skills** button above the chat input opens the folder picker directly. Existing registrations remain available across projects on the same server. Settings → Extensions → Skills lists registered folders and lets users remove them.
- An isolated Electron development run verified that cancelling the picker preserved the remote server's folder list and that selecting a folder registered it while keeping the session in its original project directory. The app type check passed.

## 2026-12-11 — Reuse skill watchers during hot reload

- Skill rescans now retain subscriptions for unchanged directories and external skill files. A scan installs watches for newly discovered targets before it releases obsolete ones.
- In two isolated Windows Electron development runs, the service loaded eight skill folders and picked up four consecutive saves to one skill. The service log recorded 40 watcher starts and 32 stops for those folders on the baseline, and 8 starts and 0 stops on the updated build during the same workload.
- The core skill and folder suites passed all 14 tests, including repeated saves, symlink retargeting, and a missing folder appearing. The core type check passed. The measurements cover watcher churn. Full skill rescans still run, and process memory and CPU utilization were not measured.

## 2026-12-11 — Reopen the source desktop without restarting an unchanged service

- The Windows developer launcher uses its existing isolated profile to remember the source service version. Reopening the same checkout with the same launcher environment can attach to its healthy background service. Staged, unstaged and new source changes and a changed launch environment invalidate the version. An explicit version still takes precedence. Missing Git or an unreadable checkout falls back to a fresh version.
- Seven launches of the Electron dev entry used one isolated Windows profile. After the initial launch, the old policy replaced the live service on both reopens. Service readiness took 3,387 and 3,400 ms, and Home accepted clicks after 15.12 and 14.04 s. With version reuse, both reopens kept the same service PID. Service readiness took 125 and 116 ms, and Home accepted clicks after 14.05 and 12.65 s. Times are two samples per policy with warm caches. A first launch still starts a service.
- Changing a launch environment variable on the final run replaced the service. The new instance created a session through the API and its composer accepted a draft. The desktop type check and 28 targeted launcher and service tests passed.
