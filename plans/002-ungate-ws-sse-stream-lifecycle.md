# Plan 002: Record WebSocket and SSE connections even when body capture is off

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for this plan in `plans/README.md` — unless a reviewer dispatched you and told you they maintain the index.
>
> **Drift check (run first)**: `git diff --stat 79014ad1..HEAD -- adapters/realm/browser/src/observers/network.ts adapters/realm/browser/src/observers/network.test.ts docs/packages/browser.mdx docs/packages/vite-plugin.mdx docs/usage.md` If any in-scope file changed since this plan was written, compare the "Current state" excerpts against the live code before proceeding; on a mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED
- **Depends on**: none (Plan 003's docs row for the blind-spot kinds is independent)
- **Category**: bug (coverage honesty)
- **Planned at**: commit `79014ad1`, 2026-12-19

## Why this matters

The browser SDK wraps `fetch`, `XMLHttpRequest` and `navigator.sendBeacon` unconditionally, but it only wraps `EventSource` and `WebSocket` when `captureNetworkBodies` is on — and that option defaults to `false` (`adapters/realm/browser/src/reticle.ts:271,397`). In an app whose data arrives over a WebSocket or an SSE stream (chat, collaboration, live dashboards), the default session therefore records **no evidence at all** that this traffic existed: no `NET_STREAM` events, and no `coverage` caveat. It is blindness the product does not declare, in the same shape the README calls the most dangerous one ("When Reticle can't see something, it says so").

This plan makes the **connection lifecycle** (`OPEN`, and `CLOSE` for WebSocket) unconditional while keeping the per-frame events and payloads behind `captureNetworkBodies`, so the default stays low-volume.

## Current state

All excerpts are from commit `79014ad1`.

`adapters/realm/browser/src/observers/network.ts:573-605` (the EventSource subclass — installed only when `captureBodies` is true):

```ts
// SSE + WebSocket frame capture — gated behind body capture, since a chatty stream is the
// high-volume case. Subclass the native constructors so the app's own usage is unchanged.
const origEventSource = window.EventSource;
const origWebSocket = window.WebSocket;
let patchedEventSource: typeof window.EventSource | undefined;
let patchedWebSocket: typeof window.WebSocket | undefined;
if (captureBodies && 'function' === typeof origEventSource) {
  window.EventSource = class extends origEventSource {
    constructor(u: string | URL, init?: EventSourceInit) {
      super(u, init);
      // `new EventSource(...)` is the app's constructor call — observation may not make it throw.
      observeSafely(() => {
        const urlFields = netUrlFields(String(u));
        emit(EventType.NET_STREAM, {
          transport: StreamTransport.SSE,
          direction: StreamDirection.OPEN,
          ...urlFields,
        });
        this.addEventListener('message', (ev: MessageEvent) => {
          observeSafely(() => {
            emit(EventType.NET_STREAM, {
              transport: StreamTransport.SSE,
              direction: StreamDirection.IN,
              ...urlFields,
              ...frameFields(ev.data, captureBodies),
            });
          });
        });
      });
    }
  };
  patchedEventSource = window.EventSource;
}
```

`network.ts:606-658` (the WebSocket subclass — same gate; note the bridge guard at `:612-613` must stay before any emit, and the `send` override at `:638-655`):

```ts
if (captureBodies && 'function' === typeof origWebSocket) {
  window.WebSocket = class extends origWebSocket {
    /** Reticle's own bridge socket is never observed — see isBridgeSocket. */
    readonly #isBridge: boolean;
    constructor(u: string | URL, protocols?: string | string[]) {
      super(u, protocols);
      this.#isBridge = isBridgeSocket(String(u));
      if (this.#isBridge) return;
      observeSafely(() => {
        const urlFields = netUrlFields(String(u));
        emit(EventType.NET_STREAM, {
          transport: StreamTransport.WS,
          direction: StreamDirection.OPEN,
          ...urlFields,
        });
        this.addEventListener('message', (ev: MessageEvent) => {
          observeSafely(() => {
            emit(EventType.NET_STREAM, {
              transport: StreamTransport.WS,
              direction: StreamDirection.IN,
              ...urlFields,
              ...frameFields(ev.data, captureBodies),
            });
          });
        });
      });
    }
    override send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
      if (this.#isBridge) {
        super.send(data);
        return;
      }
      super.send(data);
      observeSafely(() => {
        emit(EventType.NET_STREAM, {
          transport: StreamTransport.WS,
          direction: StreamDirection.OUT,
          ...netUrlFields(this.url),
          ...frameFields(data, captureBodies),
        });
      });
    }
  };
  patchedWebSocket = window.WebSocket;
}
```

`adapters/realm/browser/src/reticle.ts:271` and `:397`:

```ts
  #captureBodies = false;
...
    this.#captureBodies = true === options.captureNetworkBodies;
```

`core/src/wire/event-payloads.ts:35-40` and `:110-116` — the wire vocabulary this must stay inside:

```ts
export const StreamTransport = { SSE: 'sse', WS: 'ws', FETCH: 'fetch' } as const;
export const StreamDirection = { OPEN: 'open', IN: 'in', OUT: 'out', CLOSE: 'close' } as const;

const netStreamSchema = z
  .object({
    transport: z.nativeEnum(StreamTransport),
    direction: z.nativeEnum(StreamDirection),
    url: z.string(),
  })
  .passthrough();
```

`engine/src/question/predicate/predicate-eval.ts:722-732` — `settled` tracking keys on a `NET_STREAM` event that carries an `id`:

```ts
const openStreams = new Set<string>();
for (const e of events) {
  if (e.type !== EventType.NET_STREAM) continue;
  const id = str(e.data['id']);
  if (id === undefined) continue;
  const direction = str(e.data['direction']);
  if (StreamDirection.OPEN === direction) openStreams.add(id);
  else if (StreamDirection.CLOSE === direction) openStreams.delete(id);
}
```

**The WS/SSE stream events carry no `id` today — keep it that way.** Giving a long-lived socket an OPEN with an `id` and no matching CLOSE would make `settled` report "still streaming" forever. Do not add an `id` field.

The current tests that encode the old behaviour, in `adapters/realm/browser/src/observers/network.test.ts`:

```ts
it('does NOT patch streaming transports when body capture is off', () => {
  // :682
  window.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
  const { emit } = collect();
  const teardown = installNetwork(emit); // no captureBodies
  expect(window.WebSocket).toBe(FakeWebSocket); // untouched
  teardown();
});
```

The test doubles are `FakeWebSocket` (`:568-585`) and `FakeEventSource` (`:587-599`) in the same file; `collect()` returns `{ emit, events }`. The bridge-recursion test at `:635-652` proves the SDK's own bridge socket must never be observed (it crashes the page with a stack overflow otherwise).

## Commands you will need

| Purpose | Command | Expected on success |
| --- | --- | --- |
| Single test file | `pnpm --filter @reticlehq/browser exec vitest run src/observers/network.test.ts` | all pass |
| Package tests | `pnpm --filter @reticlehq/browser test:unit` | all pass |
| Verify | `pnpm verify` | exit 0 |
| Web e2e battery | `pnpm test:e2e` | exit 0 (~6 min; required by CLAUDE.md when an observer changes) |
| Docs guards | `pnpm lint:docs` | exit 0 |

## Scope

**In scope** (the only files you should modify):

- `adapters/realm/browser/src/observers/network.ts`
- `adapters/realm/browser/src/observers/network.test.ts`
- `docs/packages/browser.mdx`
- `docs/packages/vite-plugin.mdx`
- `docs/usage.md`

**Out of scope** (do NOT touch, even though it looks related):

- `adapters/realm/browser/src/reticle.ts` — the `captureNetworkBodies` option keeps its default `false` and its meaning for bodies/frames.
- `core/src/wire/event-payloads.ts` — no new wire field or enum value is needed; `CLOSE` already exists.
- `core/src/verdict/verified-constants.ts` — do NOT add a `BlindSpotKind` here in this plan (that is a separate vocabulary change).
- `engine/src/question/predicate/predicate-eval.ts` — do not change `settled`.
- README.md, docs/agent-cheatsheet.md, docs/capabilities.mdx — those are Plan 003's files.

## Git workflow

- Branch: `advisor/002-ungate-ws-sse-stream-lifecycle` (or the operator's current branch if they say so).
- Commit style: Conventional Commits, imperative, ≤72 chars — e.g. `fix(browser): record ws/sse connections when body capture is off`.
- Do NOT push or open a PR unless the operator instructed it.

## Steps

### Step 1: Install the two stream subclasses unconditionally

In `adapters/realm/browser/src/observers/network.ts`:

- Line 579: change `if (captureBodies && 'function' === typeof origEventSource) {` to `if ('function' === typeof origEventSource) {`
- Line 606: change `if (captureBodies && 'function' === typeof origWebSocket) {` to `if ('function' === typeof origWebSocket) {`

Update the comment immediately above (lines 573-574) so it no longer says the whole capture is gated behind body capture — say the connection lifecycle is always recorded and only the frames are gated.

**Verify**: `grep -n "if (captureBodies && 'function'" adapters/realm/browser/src/observers/network.ts` → no matches.

### Step 2: Gate the per-frame events on `captureBodies`, keep OPEN unconditional

**EventSource** (inside the constructor's `observeSafely(() => { ... })`):

- Keep the `emit(EventType.NET_STREAM, { transport: StreamTransport.SSE, direction: StreamDirection.OPEN, ...urlFields })` exactly as it is (it is now reached with or without bodies).
- Wrap the `this.addEventListener('message', ...)` registration in `if (captureBodies) { ... }` so that with bodies off a message frame emits nothing.

**WebSocket** (inside the constructor's `observeSafely(() => { ... })`):

- Keep the `OPEN` emit as it is (reached with or without bodies).
- Wrap the `this.addEventListener('message', ...)` registration in `if (captureBodies) { ... }`.
- Add, unconditionally (still inside the same `observeSafely` block, still after the `#isBridge` early return):

```ts
this.addEventListener('close', (ev: CloseEvent) => {
  observeSafely(() => {
    emit(EventType.NET_STREAM, {
      transport: StreamTransport.WS,
      direction: StreamDirection.CLOSE,
      ...netUrlFields(this.url),
      code: ev.code,
    });
  });
});
```

- In the `send` override, after `super.send(data);` add `if (!captureBodies) return;` so that with bodies off an outbound frame emits no `OUT` event (the app's send itself must still happen first, exactly as today).

**Do NOT put an `id` field on any of these NET_STREAM events** — see the `settled` note in Current state.

**Verify**: `pnpm --filter @reticlehq/browser exec vitest run src/observers/network.test.ts` → the only failing test is the old `does NOT patch streaming transports when body capture is off` (expected — Step 3 replaces it). If a DIFFERENT test fails, stop and report.

### Step 3: Update the tests

In `adapters/realm/browser/src/observers/network.test.ts`:

1. Replace the test at `:682` ("does NOT patch streaming transports when body capture is off") with one that asserts the new contract: with bodies off, `window.WebSocket` is replaced (not `FakeWebSocket`), constructing a `new window.WebSocket('ws://localhost:8787/live')` emits exactly one `NET_STREAM` with `direction: 'open'` and a `url` containing `/live` and no `frame`; `ws.send(...)` emits nothing; `ws.dispatch('message', { data: ... })` emits nothing; `teardown()` restores `window.WebSocket === FakeWebSocket`.
2. Add a test: with bodies off, `ws.dispatch('close', { code: 1000 })` emits a `NET_STREAM` with `direction: 'close'`.
3. Add a test: with bodies off, an `EventSource` construction emits one `NET_STREAM` with `transport: 'sse'`, `direction: 'open'`, and a `message` dispatch emits nothing.
4. Add a test: the bridge socket is not observed when bodies are off (`new window.WebSocket(\`ws://localhost:4400${RETICLE_WS_PATH}\`)`emits no`NET_STREAM`) — model after the existing test at `:635`.
5. Leave the existing `captureBodies: true` tests (`:609-680`) unchanged — they must still pass as the regression net for the opt-in path.

Model the new tests after the existing `:609-680` describe block, using `collect()` and `FakeWebSocket` / `FakeEventSource`.

**Verify**: `pnpm --filter @reticlehq/browser exec vitest run src/observers/network.test.ts` → all pass (old count + the new ones).

### Step 4: Update the option docs

- `docs/packages/browser.mdx:60` — change the description cell from `Record request and response bodies` to: `Record request and response bodies, and per-frame WebSocket/SSE payloads. WebSocket/SSE connection open/close is always recorded`
- `docs/packages/vite-plugin.mdx:65` — change the default cell from `` `false`. Also enabled by `VITE_RETICLE_CAPTURE_BODIES=1` `` to `` `false` (default). Also enabled by `VITE_RETICLE_CAPTURE_BODIES=1`. WebSocket/SSE connection open/close is always recorded ``
- `docs/usage.md:213` — after the sentence about `connect({ captureNetworkBodies: true })`, add one sentence: `WebSocket and SSE connection open/close are always recorded; the flag gates the per-frame payloads.`

**Verify**: `pnpm lint:docs` → exit 0; `pnpm format:check` → exit 0.

### Step 5: Run the full verification gate

Run `pnpm verify`, then `pnpm test:e2e` (CLAUDE.md: touching an observer requires the web e2e battery; it boots api + bench-app + next-smoke and takes ~6 min).

**Verify**: both exit 0. If `pnpm test:e2e` cannot run in your environment, do not skip silently — record "test:e2e NOT RUN" in your final report and in the plan's status row.

## Test plan

- New tests in `adapters/realm/browser/src/observers/network.test.ts` per Step 3: (a) bodies-off WS open emits open only, no frame, send/message emit nothing; (b) bodies-off WS close emits `close`; (c) bodies-off EventSource open only; (d) bodies-off bridge socket not observed; (e) the existing bodies-on assertions (`open/out/in` + `frame`) still pass.
- New tests must fail against the unmodified `network.ts` (before Step 1) and pass after — that is the regression proof for this fix.
- Structural pattern: the existing `describe('installNetwork (WebSocket / SSE frames, Network 1f)')` block at `network.test.ts:601-689`.

## Done criteria

Machine-checkable. ALL must hold:

- [ ] `grep -n "if (captureBodies && 'function'" adapters/realm/browser/src/observers/network.ts` returns no matches
- [ ] `grep -n "StreamDirection.CLOSE" adapters/realm/browser/src/observers/network.ts` shows the WebSocket close listener
- [ ] `grep -n "does NOT patch streaming transports" adapters/realm/browser/src/observers/network.test.ts` returns no matches
- [ ] `pnpm --filter @reticlehq/browser exec vitest run src/observers/network.test.ts` exits 0
- [ ] `pnpm verify` exits 0
- [ ] `pnpm test:e2e` exits 0 (or is recorded as NOT RUN with the reason)
- [ ] `pnpm lint:docs` exits 0
- [ ] `git status --short` shows only the five in-scope files (plus `plans/README.md`)
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- The `network.ts` / `reticle.ts` / `event-payloads.ts` excerpts above do not match the live code.
- Removing the `captureBodies` gate makes any test OTHER than the one named in Step 2 fail after the Step 2 change — in particular, anything that asserts the bridge socket is observed, or that `settled` hangs.
- `FakeWebSocket` cannot drive a `'close'` listener (for example, if the double is changed to not expose `addEventListener`) — report rather than rewriting the double wholesale.
- You find another call site that installs the EventSource/WebSocket subclasses outside `installNetwork` — stop, this plan assumed one site.
- A step's verification fails twice after a reasonable fix attempt.

## Maintenance notes

- **The default is now: connection lifecycle on, frames off.** A future change to `frameFields` or the message listeners must keep the `captureBodies` gates on the frame emissions (IN/OUT) or the default gets a per-frame firehose again.
- **Do not add an `id` to WS/SSE `NET_STREAM` events** without pairing it with a CLOSE for every path (including a socket that never closes) — `settled` treats an OPEN with an id and no CLOSE as in-flight forever (`predicate-eval.ts:722-732`).
- The EventSource path has no `close` event (browsers auto-reconnect); `StreamDirection.CLOSE` is emitted for WebSocket only.
- A follow-up (out of scope here) could declare "stream frames not captured" as a `BlindSpotKind` when `captureNetworkBodies` is false, so `coverage` spells out the frame-level blindness as well. Plan 003 documents the kinds that exist today.
