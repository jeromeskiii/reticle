# Plan 003: Disclose every blind-spot kind in the agent and user docs

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for this plan in `plans/README.md` — unless a reviewer dispatched you and told you they maintain the index.
>
> **Drift check (run first)**: `git diff --stat 79014ad1..HEAD -- README.md docs/agent-cheatsheet.md docs/capabilities.mdx` If any in-scope file changed since this plan was written, compare the "Current state" excerpts against the live code before proceeding; on a mismatch, treat it as a STOP condition.

## Status

- **Priority**: P2
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none (does not require Plan 002 to land first — if Plan 002 has landed, the "Can't see yet" wording should keep the WebSocket/SSE connection-lifecycle note in step 1)
- **Category**: docs
- **Planned at**: commit `79014ad1`, 2026-12-19

## Why this matters

`coverage: partial` is how Reticle keeps its "never a quiet pass" promise: a verdict carries `coverage_spots: [{ kind, count }]` when something was unobservable. The wire vocabulary (`BlindSpotKind`) has **nine** kinds, but the agent-facing cheat sheet names only **two** of them, and **three kinds appear in no user-facing document at all**: `rate-limited`, `wrapped-network`, `uninstrumented-frame`. A reader who is told the list is "cross-origin iframe, closed shadow root" will not know what `coverage_spots: [{kind: "wrapped-network"}]` means when it arrives on a verdict.

This plan brings the docs in line with the vocabulary — no code changes.

## Current state

All excerpts are from commit `79014ad1`.

`core/src/verdict/verified-constants.ts:185-254` — the nine `BlindSpotKind` values (the canonical list):

| kind | one-line meaning (from the engine's label map, `engine/src/evidence/blind-spots.ts:48-88`) |
| --- | --- |
| `closed-shadow-root` | closed shadow root unobserved |
| `cross-origin-iframe` | cross-origin frame unobserved |
| `uninstrumented-frame` | same-origin frame: DOM observed, network NOT — requests it makes are invisible |
| `virtualized-unmounted` | virtualized unmounted row unobserved |
| `rate-limited` | events dropped by the bridge rate cap → the window is SAMPLED (this is the only **impeaching** kind — verdict downgraded) |
| `unwatched-state` | no subscribable store registered → empty `stateDiffs` means unwatched, not unchanged |
| `wrapped-network` | fetch was already wrapped before Reticle → recorded requests may differ from what was sent |
| `unobserved-ipc` | Electron renderer with no Reticle preload → no `ipcRenderer.invoke` observed |
| `verdictless-send` | one-way IPC send dispatched with NO verdict — cannot be confirmed from the page |

`engine/src/evidence/blind-spots.ts:107-109` — only `RATE_LIMITED` impeaches the capture:

```ts
export function impeachesCapture(kind: BlindSpotKind): boolean {
  return kind === BlindSpotKind.RATE_LIMITED;
}
```

`engine/src/evidence/blind-spots.ts:65-66` — the rate-limited label names the env var and the value to try:

```ts
  [BlindSpotKind.RATE_LIMITED]: (n) =>
    `${String(n)} event${1 === n ? '' : 's'} dropped by the bridge rate cap, so this window is SAMPLED. Set ${ReticleEnv.MAX_MESSAGES_PER_SECOND}=${String(TRANSPORT_LIMITS.MAX_MESSAGES_PER_SECOND * 5)} and restart the daemon, then re-run this drive`,
```

`TRANSPORT_LIMITS.MAX_MESSAGES_PER_SECOND` is `20000` (`core/src/wire/constants/constants.ts:213`), so the suggested value is `100000`.

`README.md:258-271` — the Limits table today:

```markdown
## Limits

A verification tool that oversells its reach is worse than none.

|  |  |
| --- | --- |
| **Strong** | silent failed requests, state that disagrees with the screen, stale caches, double-submits, a write that failed while the UI moved on |
| **Partial** | races around a single action. It detects `request-never-settled` and `duplicate-request`; it is not a scheduler-level race analyser |
| **Not the tool** | cross-browser rendering, visual regressions, sites you don't own. That's Playwright |
| **Can't see yet** | IndexedDB, Web Workers, closed shadow roots, cross-origin iframes |
```

`docs/agent-cheatsheet.md:108` — the sentence that names only two kinds:

```markdown
**Truncation and coverage are declared, never silent.** A big `reticle_look { action: "state" }` read carries `truncation` when the transport caps dropped items; its presence means "this is NOT the whole value", so an absence assertion over a truncated read proves nothing; scope with `path`/`depth` instead. A `reticle_assert` verdict carries `coverage` when part of the page was unobservable (cross-origin iframe, closed shadow root); a green then means "nothing failed in the part I could see", not "the page is correct". Both fields are **omitted when everything was fine**, so their presence is the warning.
```

`docs/capabilities.mdx` — under `## Handing results to something else` the subsections are `### The CI artifact` (line 440), `### The capability contract` (line 489), `### Talking to the human` (line 503). There is **no** section that lists the blind-spot kinds or explains `coverage_spots`.

What is already documented elsewhere (do not remove it): closed shadow roots and cross-origin iframes are in README's "Can't see yet"; `unobserved-ipc` and `verdictless-send` are described in `docs/desktop.mdx:96,286,319,117`; `unwatched-state` is described in `docs/troubleshooting.mdx:213-220` and `docs/state-management.mdx:7`; `virtualized-unmounted` behaviour is described in `docs/usage.md:495`.

## Commands you will need

| Purpose     | Command             | Expected on success |
| ----------- | ------------------- | ------------------- |
| Docs guards | `pnpm lint:docs`    | exit 0              |
| Format      | `pnpm format:check` | exit 0              |
| Verify      | `pnpm verify`       | exit 0              |

## Scope

**In scope** (the only files you should modify):

- `README.md` (the `## Limits` table only)
- `docs/agent-cheatsheet.md` (the paragraph at line 108 only)
- `docs/capabilities.mdx` (one new subsection)

**Out of scope** (do NOT touch, even though it looks related):

- `core/src/verdict/verified-constants.ts`, `engine/src/evidence/blind-spots.ts` — the vocabulary and labels are correct as they are; this plan is docs only.
- `docs/desktop.mdx`, `docs/troubleshooting.mdx`, `docs/usage.md`, `docs/state-management.mdx` — they already describe their kinds.
- `docs/packages/browser.mdx`, `docs/packages/vite-plugin.mdx` — Plan 002's files.
- Any other README section.

## Git workflow

- Branch: `advisor/003-disclose-blind-spot-kinds` (or the operator's current branch if they say so).
- Commit style: Conventional Commits, imperative, ≤72 chars — e.g. `docs: name all nine blind-spot kinds where coverage is explained`.
- Do NOT push or open a PR unless the operator instructed it.

## Steps

### Step 1: Extend the README Limits table

In `README.md`, replace the single `**Can't see yet**` row with two rows (keep the table's existing header/separator and the rows above it untouched):

```markdown
| **Can't see yet** | IndexedDB, Web Workers, closed shadow roots, cross-origin iframes, WebRTC data channels, BroadcastChannel, cross-tab storage events, and the network of a same-origin frame | | **Declared per verdict** | when part of the page is unobservable the verdict carries `coverage` and names the kinds in `coverage_spots`: closed shadow roots, cross-origin iframes, a same-origin frame's network, virtualized unmounted rows, a `fetch` wrapped before Reticle, bridge rate-cap sampling, no registered store, Electron without the preload, one-way IPC sends. Rate-cap sampling is a sample and downgrades the verdict to `unknown` |
```

**Verify**: `grep -n "Declared per verdict" README.md` → one matching line; `grep -n "Can't see yet" README.md` → still present.

### Step 2: Fix the cheat sheet's coverage sentence

In `docs/agent-cheatsheet.md`, replace the **entire** paragraph that begins `**Truncation and coverage are declared, never silent.**` (line 108) with the following single paragraph. The replacement already includes the opening `**Truncation and coverage...**` sentence and the closing `Both fields are...` sentence — replace the whole old paragraph with it, do NOT also keep the old final sentence (that would duplicate it):

```markdown
**Truncation and coverage are declared, never silent.** A big `reticle_look { action: "state" }` read carries `truncation` when the transport caps dropped items; its presence means "this is NOT the whole value", so an absence assertion over a truncated read proves nothing; scope with `path`/`depth` instead. A `reticle_assert` verdict carries `coverage` when part of the page was unobservable — nine reasons can make it partial (closed shadow root, cross-origin iframe, a same-origin frame's network, a virtualized unmounted row, a `fetch` wrapped before Reticle, bridge rate-cap sampling, no registered store, Electron without the preload, a one-way IPC send) — and `coverage_spots` names the kind(s) that applied; a green then means "nothing failed in the part I could see", not "the page is correct". Rate-cap sampling is the one kind that impeaches the capture and downgrades the verdict to `unknown`. Both fields are **omitted when everything was fine**, so their presence is the warning. The full table is in `capabilities` → "When coverage is partial".
```

**Verify**: `grep -n "nine reasons" docs/agent-cheatsheet.md` → one matching line.

### Step 3: Add the canonical table to `docs/capabilities.mdx`

Insert a new subsection immediately before `### The capability contract` (line 489) under `## Handing results to something else`:

```markdown
### When coverage is partial

A verdict that touched something unobservable is not silently green: it carries `coverage: partial`, the kinds in `coverage_spots: [{ kind, count }]`, and a human-readable `coverage` note. The kinds:

| `kind` | What it means | What to do |
| --- | --- | --- |
| `closed-shadow-root` | closed shadow root(s) could not be observed | none — structural boundary |
| `cross-origin-iframe` | cross-origin frame(s) could not be observed | none — structural boundary |
| `uninstrumented-frame` | same-origin frame(s): DOM is observed, network is not — requests they make are invisible | assert on the DOM/state the frame produces |
| `virtualized-unmounted` | virtualized row(s) not in the DOM because they were never rendered | `reticle_scroll_to` the row into the DOM first |
| `rate-limited` | events were dropped by the bridge rate cap, so the window is a SAMPLE — this kind impeaches the capture and the verdict is downgraded to `unknown` | set `RETICLE_MAX_MESSAGES_PER_SECOND=100000` and restart the daemon, then re-run |
| `wrapped-network` | `fetch` was already wrapped before Reticle connected (an interceptor or polyfill), so recorded requests may differ from what was sent | connect earlier, or assert on app state instead |
| `unwatched-state` | no subscribable store is registered, so NO state change is observed — an empty `stateDiffs` means unwatched, not unchanged | `registerStore(name, store)` with the store itself, not a getter |
| `unobserved-ipc` | Electron renderer with no Reticle preload — no `ipcRenderer.invoke` is observed | add `require('@reticlehq/electron/preload')` to the preload |
| `verdictless-send` | a one-way IPC `send` was dispatched with no verdict to observe — the renderer never learns whether the main process handled it | not confirmable from the page; assert on the effect it produces |

Every kind except `rate-limited` is a boundary, not an impeachment: what WAS observed is completely observed. `rate-limited` means events were dropped, so any claim over that window may be a false negative.
```

**Verify**: `grep -n "When coverage is partial" docs/capabilities.mdx` → one matching line; `grep -c "rate-limited\|wrapped-network\|uninstrumented-frame" docs/capabilities.mdx` → ≥ 3.

### Step 4: Run the docs gates

Run `pnpm lint:docs` and `pnpm format:check`.

**Verify**: both exit 0. (If `format:check` fails on your edit, run `pnpm format` and re-run.)

### Step 5: Run the full verification gate

Run `pnpm verify`.

**Verify**: exit 0.

## Test plan

Docs-only change; the docs guards are the tests:

- `pnpm lint:docs` runs `docs-code-blocks.test.ts`, `docs-commands-run.test.ts`, `guidance-commands-run.test.ts`, `docs-index-coverage.test.ts`, `e2e-surface-drift.test.ts`, `published-skill-artifacts.test.ts`.
- `pnpm verify` covers format, lint, typecheck and the unit suite.

No new test files are added.

## Done criteria

Machine-checkable. ALL must hold:

- [ ] `grep -n "Declared per verdict" README.md` returns one match
- [ ] `grep -n "nine reasons" docs/agent-cheatsheet.md` returns one match
- [ ] `grep -n "When coverage is partial" docs/capabilities.mdx` returns one match
- [ ] for each of the nine kinds, `grep -rn "<kind>" docs/capabilities.mdx` returns at least one match
- [ ] `pnpm lint:docs` exits 0
- [ ] `pnpm verify` exits 0
- [ ] `git status --short` shows only `README.md`, `docs/agent-cheatsheet.md`, `docs/capabilities.mdx` (plus `plans/README.md`)
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- The `README.md` Limits table or the `docs/agent-cheatsheet.md:108` paragraph does not match the excerpts above.
- `docs/capabilities.mdx` has no `### The capability contract` heading to anchor the insertion.
- Any `pnpm lint:docs` guard fails on the new content after one reasonable fix attempt (for example, a doc-path or version guard).
- A fact in the table disagrees with the engine's label map in `engine/src/evidence/blind-spots.ts:48-88` — read that map and use its wording rather than inventing any.

## Maintenance notes

- **Nine kinds is a count that can drift.** `core/src/verdict/verified-constants.ts` is the source of truth; the engine's `LABEL` map in `engine/src/evidence/blind-spots.ts` must have an entry for every kind (a TypeScript `Record<BlindSpotKind, ...>` makes a missing one fail to compile). If a new kind is added, update the README row, the cheat sheet sentence, and the capabilities table in the same change.
- The doc guards check runnable code blocks and docs paths, not prose claims — so this table is not automatically checked against the enum. That is a known gap, not an invitation to add a new guard without an incident.
- `impeachesCapture` (`engine/src/evidence/blind-spots.ts:107-109`) is the fact behind "rate-limited is the one kind that downgrades the verdict". If a second kind becomes impeaching, this text must change.
