---
title: Flows and the recorder
description: 'Record an interactive run once and replay it forever as a git-checked, self-healing program anchored on meaning, not selectors.'
icon: repeat
---

A **flow** is a recorded interactive run that Reticle stores as JSON under `.reticle/flows/` and replays with no AI model in the loop. Steps use semantic anchors rather than volatile `eXX` refs or coordinates. Anchors can survive some refactors; when one drifts, replay reports what changed and `reticle_verify { action: "heal" }` can propose a rebind.

Reticle turns an interactive run into a **git-checked, replayable program** stored under `.reticle/`. Flows are anchored on **meaning** (testid + signal), not volatile element refs or coordinates, so they survive refactors, and when an anchor does drift, Reticle tells you _why_ and can repair it. This is what makes Reticle "the project's living test suite a human seeds and an agent maintains."

> All of this is on-disk and human-readable, so flows are reviewed in PRs and diffed like code.

## Tool surfaces and notation

Examples use `tool({ ... })` as shorthand for an MCP tool name and its arguments object, not JavaScript to paste into a shell. `reticle_verify` and `reticle_act_and_wait` are on the default surface. The recording, annotation, contract and named-flow tools below are on the **extended surface**: start the daemon with `RETICLE_ADVERTISE_ALL_TOOLS=1` and call them through `reticle_run`. The default nine do not advertise `reticle_run`. Use `reticle_tools` to inspect the surface available to your client.

## The `.reticle/` directory

When you record or save a contract, Reticle writes a git-checked workspace next to your app:

```
.reticle/
  contract.json            # the app's testable surface (testids, signals, stores)
  flows/
    create-drop.json       # a recorded, anchored, replayable flow
  baselines/               # snapshot baselines (co-located)
```

The server resolves `.reticle/` from the working directory it runs in (your project root). A fresh agent can read `.reticle/contract.json` to learn the testable surface **without grepping your source**.

## The contract: advertise the testable surface

In your app, declare what's testable (see [Step 6 in Getting Started](getting-started.md)):

```ts
import { registerCapabilities } from '@reticlehq/react';
registerCapabilities({
  testids: ['add-task', 'checkout'],
  signals: ['order:saved'],
  stores: ['cart'],
});
```

Then persist it to disk so it's committed and any agent can read it:

| Tool | What it does |
| --- | --- |
| `reticle_run({ tool: "reticle_capabilities", args: {} })` | the live testable surface `{ testids, signals, stores, flows }` |
| `reticle_run({ tool: "reticle_contract_save", args: {} })` | write the live capabilities to `.reticle/contract.json` (versioned, diffable) |

## Create a flow

**(a) Agent-recorded.** A drive can be saved automatically when the session ends. To name a recording deliberately, use the extended surface. Start the recording, drive a consequence-checked action, annotate its intended outcome, stop it, and save it:

```jsonc
reticle_run({ tool: "reticle_record", args: { action: "start", recordingName: "create-task" } })
// Find the button with reticle_look { action: "find" }; use its returned ref below.
reticle_act_and_wait({ ref: "e7", action: "click", until: { kind: "signal", name: "task:created" } })
reticle_run({ tool: "reticle_annotate", args: { flow: "create-task", kind: "success-state", signal: "task:created" } })
reticle_run({ tool: "reticle_record", args: { action: "stop", recordingName: "create-task" } })
reticle_run({ tool: "reticle_flow_save", args: { flowName: "create-task", intent: "Create a task" } })
```

Here `e7` is illustrative: use the ref returned by the live page, and declare a signal your app actually emits. `flowName` selects the recording; optionally pass `saveAs` to choose a different filename. Check the save result's assertion grade: actions alone do not prove the intended outcome.

**(b) Human-recorded (the recorder toolbar).** With the presenter on (`present: true`), the floating panel hosts a recorder: a human clicks the golden path in the page and Reticle captures each interaction as a semantic-anchored step. Persist it with `reticle_run({ tool: "reticle_flow_save_recorded", args: { flowName: "create-task" } })` on the extended surface. The agent can then replay it. Annotations are structured; free natural-language annotations are not compiled into predicates.

### What a flow file looks like

```json
{
  "version": 1,
  "name": "create-task",
  "createdAt": 1700000000000,
  "steps": [
    {
      "tool": "reticle_act",
      "anchor": { "kind": "testid", "value": "add-task" },
      "action": "click",
      "expect": { "signal": "task:created" }
    }
  ],
  "success": { "signal": "task:created" }
}
```

Each step binds to a **semantic anchor**, never a `eXX` ref: a `testid`/`signal` when available, else an auto-derived `component` anchor (component name + source `file:line`) for an element with no testid, so the flow stays stable with zero hand-added testids. Only when none of those resolve is a step kept `degraded: true` (a last-resort "add a testid here" marker) rather than silently dropped.

## Run a flow

```jsonc
reticle_run({ tool: "reticle_flow", args: { action: "list" } })
reticle_run({ tool: "reticle_flow", args: { action: "load", flowName: "create-task" } })
reticle_run({ tool: "reticle_flow_replay", args: { flowName: "create-task" } })
```

**Watch it replay on the page.** When the presenter is on (`present: true`), a replay isn't silent. Each step drives the real page, so the synthetic cursor flies to the element, the focus ring lands, and the activity log streams the journey live. You (or a teammate) literally watch the saved journey re-walk itself on your app, then see the verdict land. It's the fastest way to _see_ that a flow still works, not just read a green checkmark.

`reticle_flow_replay` returns a status:

- `ok`: every anchor resolved and every `expect` held.
- `drift`: an anchor missed (a testid was renamed, or a signal never fired). The result is **legible**, never a blind failure: `{ step, anchor, drift: { reasonKind: "testid_not_found", nearest: "send-message" } }`. (This is the "whose fault is it" principle.)
- `error`: the flow file is missing/invalid, or a resolved action failed. Runtime failures include the failed step and a top-level error envelope.

An `ok` replay can also carry `unverifiable` when the flow asserts no consequence; it is not proof that the feature works.

A testid-_preserving_ refactor can keep an anchor resolvable. When available, a component + source location (`{ kind: "component", component, source: { file, line } }`) can anchor a step without a testid; replay resolves the anchor against the live page.

### The decision envelope: what to do next, not just pass/fail

On a `drift` or `error`, the replay result carries a `decision` an agent can act on directly:

```jsonc
decision: {
  verdict: "drift",
  whatChanged: "testid \"fault-500\" not found",
  whereInSource: "src/Diagnostics.tsx:16",   // file:line, from the component/source anchor
  suggestedFix: "rebind the anchor to \"fault-404\" (closest survivor)",
  nextAction: "rebind the anchor to \"fault-404\", or update the flow if the change was intended."
}
```

This is the feedback a human reviewer used to give, made machine-actionable, so the agent decides its next move without one.

## Verify the whole suite in one call

`reticle_verify {action:"flows"}` replays **every** saved flow (or a named subset) deterministically, with no LLM per flow, and returns one consolidated verdict. This is the regression check to run after any change:

```jsonc
reticle_verify({ action: "flows" })
// → { status: "fail", total: 4, passed: 3, failed: 1,
//     summary: "3/4 flows pass, 1 needs attention: ship-deploy",
//     failures: [{ flow: "ship-deploy", verdict: "drift",
//                  whatChanged: "...", whereInSource: "src/...:NN", nextAction: "..." }] }
```

Passing flows are counted; only failures carry detail (token-cheap). Build → `reticle_verify {action:"flows"}` → fix from each failure's `nextAction` → repeat: the autonomous regression loop.

## Self-healing: the agent maintains the flow

When a testid is renamed, the flow drifts. `reticle_verify { action: "heal" }` proposes (and optionally applies) the nearest-match rebind, so flows don't rot:

```jsonc
reticle_verify({ action: "heal", flowName: "create-task" })               // PROPOSE only, never writes
// → { status: "drift", applied: false,
//     proposals: [{ step: 0, from: "add-tassk", to: "add-task", confidence: 0.8 }] }

reticle_verify({ action: "heal", flowName: "create-task", apply: true })  // rewrite the anchor on disk
// → { status: "healed", applied: true, proposals: [...] }
```

With `apply: false` the flow file is **never modified**; you get the proposed diff to review. With `apply: true` Reticle checks confident rebinds before writing. A broken declared success consequence is refused; a flow with only step-level consequences may need a subsequent replay to check those steps. A drift with **no** confident nearest match leaves the file untouched.

## Annotations (structured)

`reticle_annotate` attaches a structured annotation that compiles into the flow, so replay is a _checked_ re-run, not a blind macro:

- `assert-signal` / `assert-visible` → a step `expect` predicate (the invariant).
- `mark-dynamic` → a `flow.dynamic[]` entry; replay asserts the region's _presence_ but **not its words** (the LLM-output case: assert `caption:generated`, ignore the caption text).
- `success-state` → `flow.success` (the golden end condition). Pass `signal`/`testid`, or `statePath` (+ `store`, `equals`) to make the golden condition a **store-truth** assertion against the app's own source of truth, which no DOM read can reach (e.g. `statePath: "deployments.0.status", equals: "live"` fails the flow if a deploy only _looks_ shipped on screen). State assertions are graded as consequences, so they satisfy the business-outcome oracle.

## Flows are your test suite

`.reticle/` flows can be executed as CI specs via `@reticlehq/test`'s `flowsAsSpecs`, replayed with their `expect`/`success` predicates and skipping `dynamic` regions. See [Testing with Reticle](testing.md).

## Tool reference

| Tool | Args | Returns |
| --- | --- | --- |
| `reticle_run` → `reticle_contract_save` | `args: { sessionId? }` | writes `.reticle/contract.json` |
| `reticle_run` → `reticle_record` | `args: { action: "start" \| "stop", recordingName }` | start/stop capturing the agent's acts |
| `reticle_run` → `reticle_flow_save` | `args: { flowName, saveAs?, intent? }` | persist a named recording |
| `reticle_run` → `reticle_flow_save_recorded` | `args: { flowName? }` | persist a human-recorded (toolbar) flow |
| `reticle_run` → `reticle_flow` | `args: { action: "list" }` | flows on disk |
| `reticle_run` → `reticle_flow` | `args: { action: "load", flowName }` | the flow JSON |
| `reticle_run` → `reticle_flow_replay` | `args: { flowName }` | `{ status, steps, decision?, unverifiable? }` |
| `reticle_verify {action:"flows"}` | `{ names?, sessionId? }` | suite verdict `{ status, passed, failed, failures[] }` |
| `reticle_verify { action: "heal" }` | `{ flowName, apply? }` | propose / apply nearest-match rebind |
| `reticle_run` → `reticle_annotate` | `args: { flow?, kind, … }` | compile a structured annotation into the recording |

> Flow `name` must be a single safe path segment (no `/`, `\`, `..`, or leading dot).
