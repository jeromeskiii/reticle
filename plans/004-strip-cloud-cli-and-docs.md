# Plan 004: Remove the cloud CLI command family and its docs

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for this plan in `plans/README.md` — unless a reviewer dispatched you and told you they maintain the index.
>
> **Drift check (run first)**: `git diff --stat 79014ad1..HEAD -- server/src/command/cli.ts server/src/command/cli/cli-parse.ts server/src/command/cli/cloud-cli.ts server/src/command/cli/cloud-login.ts server/src/command/cli/cloud-kit.ts server/src/command/cli/auth server/src/command/cli/front-door.test.ts server/src/command/cli/cloud-cli.test.ts server/src/command/cli/cloud-cli-verbs.test.ts server/src/command/cli/help-reaches-every-command.test.ts server/src/guards/docs/guidance-commands-run.test.ts server/src/memory/cloud/account-state.ts server/src/memory/recall/memory-tools.ts server/src/directory-reach.test.ts docs/cli/cloud.mdx docs/cli/help.mdx docs/docs.json` If any in-scope file changed since this plan was written, compare the "Current state" excerpts against the live code before proceeding; on a mismatch, treat it as a STOP condition.

## Status

- **Priority**: P2
- **Effort**: M
- **Risk**: MED
- **Depends on**: none (disjoint from Plans 001–003)
- **Category**: tech-debt (CLI surface + docs)
- **Planned at**: commit `79014ad1`, 2026-12-19

## Why this matters

The product is used local-first, without a Reticle Cloud sign-in. The cloud CLI command family — thirteen subcommands (`login`, `logout`, `whoami`, `link`, `project`, `config`, `issues`, `memory`, `push`, `sync`, `runs`, `regression`, `share`) — is still wired into the CLI's front door, printed in the usage/help text, and documented by its own docs page and nav entry. These commands dispatch before the local parser (`cli.ts:818`), which means they also carry a `--help` special case and a whole auth/keystore/device-flow subsystem. Removing them narrows the CLI to its local commands and removes the documentation for a sign-in flow that is going away.

This plan removes the CLI commands, their docs, and the test/guard/import edits that deletion requires. It intentionally does **not** remove the remaining cloud runtime (sync daemon, env-var config, account state, HUD strings) — that is a separate follow-up, listed in "Out of scope".

## Current state

All excerpts are from commit `79014ad1`.

**The cloud CLI family** (the 13 verbs, dispatched before the local parser):

- `server/src/command/cli/cloud-cli.ts` (33 KB) — defines the command set and the whole async client. `CLOUD_COMMANDS` at lines 57-71, `isCloudCommand` at 72, `runCloudCommand` at 735:

```ts
const CLOUD_COMMANDS: ReadonlySet<string> = new Set([
  'login',
  'logout',
  'whoami',
  'link',
  'project',
  'config',
  'issues',
  'memory',
  'push',
  'sync',
  'runs',
  'regression',
  'share',
]);
export const isCloudCommand = (cmd: string | undefined): boolean =>
  cmd !== undefined && CLOUD_COMMANDS.has(cmd);
```

- `server/src/command/cli/cloud-login.ts` (10 KB) — `cmdLogin` / `cmdLogout`, device flow + email code flow; imports `server/src/command/cli/cloud-kit.ts`, `server/src/command/cli/auth/device-flow.ts`, `server/src/command/cli/auth/cloud-session.ts`.
- `server/src/command/cli/cloud-kit.ts` (5.7 KB) — shared CLI helpers (`DEFAULT_URL`, `RETICLE_DIR`, `SESSION_FILE`, `CREDENTIALS_FILE`, `home`, `err`, `hint`, `emit`, `readJson`, `flags`, `readSession`, `readSessionFor`, `baseUrl`, `bearer`, `api`). Only imported by `cloud-cli.ts`, `cloud-login.ts`, and `server/src/memory/cloud/account-state.ts` (one constant — see coupling below).
- `server/src/command/cli/auth/cloud-keystore.ts` (5.3 KB), `server/src/command/cli/auth/cloud-session.ts` (2.8 KB), `server/src/command/cli/auth/device-flow.ts` (2.4 KB) — imported only by the cloud CLI modules above.

**The command list in the parser** — `server/src/command/cli/cli-parse.ts`: `KNOWN_COMMANDS` includes the cloud verbs at lines 181-193:

```ts
  // Cloud subcommands dispatch before the local parser but are still commands a human ran.
  'login',
  'logout',
  'whoami',
  'link',
  'project',
  'config',
  'push',
  'runs',
  'issues',
  'memory',
  'regression',
  'share',
```

and `CLI_USAGE` (the help text) carries the cloud block at lines 97-107:

```ts
Cloud (link this project to Reticle; runs/flows recorded on the dashboard):
  reticle login [--url <u>] [--email <e>] [--code <c>] [--org <n>]
                                                       (browser device flow by default; --email mails a code)
  reticle logout [--url <u>]                           (sign out of ONE host; others stay signed in)
  reticle link  [--project <name|id>]                  (bind this repo: mints a scoped key, writes .reticle/cloud.json)
  reticle whoami                                        (who am I signed in as, and is this repo attached?)
  reticle project <ls|create <name>>                   (list or create cloud projects)
  reticle config [--runs on|off] [--memory on|off] [--flows on|off] [--verify local|server]
  reticle push | sync [--watch]                        (one sync cycle: send the difference, collect decisions)
  reticle runs | regression | share <runId>            (read cloud state; regression exits 3 if any flow broke)
```

**The dispatch in the CLI entrypoint** — `server/src/command/cli.ts:48` and `:817-827`:

```ts
import { isCloudCommand, runCloudCommand } from './cli/cloud-cli.js';
...
  // Cloud subcommands (login/link/project/config/push) are a distinct family with their own async client;
  // handle them before the local typed parser so `reticle login` etc. work as one tool.
  if (isCloudCommand(argv[0])) {
    // Asking a command what it does is never a request to run it. ...
    if (argv.some((arg) => '--help' === arg || '-h' === arg)) {
      process.stdout.write(`${CLI_USAGE}\n`);
      return;
    }
    void runCloudCommand(argv).then((code) => process.exit(code));
    return;
  }
```

**The one import that couples a kept module to a deleted one** — `server/src/memory/cloud/account-state.ts:17`:

```ts
import { SESSION_FILE } from '@/command/cli/cloud-kit.js';
```

`account-state.ts` is kept (it feeds the HUD account snapshot and impact store), so only the constant needs to survive the deletion.

**Tests that assume the cloud commands exist:**

- `server/src/command/cli/cloud-cli.test.ts` — `api()` JSON-parse guard via `runCloudCommand`.
- `server/src/command/cli/cloud-cli-verbs.test.ts` — verb-level contracts for the cloud commands (33 KB).
- `server/src/command/cli/help-reaches-every-command.test.ts` — imports `isCloudCommand`; its entire premise is the cloud dispatch's `--help` gap.
- `server/src/command/cli/front-door.test.ts:93` — `const HELP_MUST_ANSWER = ['init', 'serve', 'status', 'link', 'push', 'runs'];` spawns the built CLI; the cloud entries stop being commands after this plan.
- `server/src/guards/docs/guidance-commands-run.test.ts:24` imports `isCloudCommand`, and lines 120-130 contain:

```ts
if (isCloudCommand(inv.argv[0])) continue;
```

- `server/src/memory/recall/memory-tools.ts:34` — a guard-checked guidance string (the guard scans `server/src` for `npx @reticlehq/server <verb>` invocations and runs them through the parser):

```ts
  [MemoryUnavailable.NOT_LINKED]:
    'this project is not linked to a Reticle workspace, so there is no shared memory to read. Run `npx @reticlehq/server login` in the project to link it.',
```

(`server/src/guards/docs/guidance-commands-run.test.ts` is the guard; it is why this string must be reworded in the same change. After the edits it is the only `npx @reticlehq/server <cloud verb>` invocation in `server/src`.)

**The directory-reach registry** — `server/src/directory-reach.test.ts:435` has an entry for the `auth` directory that is about to disappear:

```ts
  auth: ['machine', 'cloud'],
```

The guard fails on a stale entry (a declared edge whose directory is gone), so this line must be removed when `server/src/command/cli/auth/` is deleted.

**Docs:**

- `docs/cli/cloud.mdx` — 6,143 bytes, "reticle cloud commands" page covering `login`, `logout`, `whoami`, `link`, `project`, `config`, `push`, `runs`, `regression`, `share`.
- `docs/docs.json:135` — `"cli/cloud"` is the last page in the "CLI commands" group.
- `docs/cli/help.mdx:58-65` — the "Real capture" block repeats the cloud lines from `CLI_USAGE`.

`server/docs/` is a generated, gitignored copy produced by `scripts/pack-docs.mjs` at pack time — never edit it. Edit `docs/` only.

## Commands you will need

| Purpose | Command | Expected on success |
| --- | --- | --- |
| Build | `pnpm build` | exit 0 |
| Targeted server tests | `pnpm --filter @reticlehq/server exec vitest run src/command/cli/front-door.test.ts src/guards/docs/guidance-commands-run.test.ts src/directory-reach.test.ts src/orphan-modules.test.ts` | exit 0 |
| Docs guards | `pnpm lint:docs` | exit 0 |
| Format | `pnpm format:check` (fix with `pnpm format`) | exit 0 |
| Full verify | `pnpm verify` | exit 0 |

(`front-door.test.ts` spawns `server/dist/command/cli.js`, so `pnpm build` must run before it.)

## Scope

**In scope** — delete these files:

- `server/src/command/cli/cloud-cli.ts`
- `server/src/command/cli/cloud-login.ts`
- `server/src/command/cli/cloud-kit.ts`
- `server/src/command/cli/auth/cloud-keystore.ts`
- `server/src/command/cli/auth/cloud-session.ts`
- `server/src/command/cli/auth/device-flow.ts`
- `server/src/command/cli/cloud-cli.test.ts`
- `server/src/command/cli/cloud-cli-verbs.test.ts`
- `server/src/command/cli/help-reaches-every-command.test.ts`
- `docs/cli/cloud.mdx`

**In scope** — modify these files:

- `server/src/command/cli.ts`
- `server/src/command/cli/cli-parse.ts`
- `server/src/command/cli/front-door.test.ts`
- `server/src/guards/docs/guidance-commands-run.test.ts`
- `server/src/memory/cloud/account-state.ts`
- `server/src/memory/recall/memory-tools.ts`
- `server/src/directory-reach.test.ts`
- `docs/docs.json`
- `docs/cli/help.mdx`

**Out of scope** (do NOT touch, even though it looks related):

- `adapters/realm/browser/src/presenter/presenter-account.ts` and `presenter-report-copy.ts` and their tests — the HUD sign-in copy still names `reticle login` / `reticle link` / `reticle logout`; deciding what the account UI says now is a product decision (follow-up).
- `core/src/words/upgrade.ts` — capability marketing copy mentions `reticle login`.
- `server/src/memory/cloud/*` — the cloud sync daemon, `cloud-config.ts`, `cloud-sync.ts`, `account-state.ts` logic, and `RETICLE_CLOUD_*` env support stay compiled and working (reached via env or config, not the CLI).
- `server/src/memory/recall/memory-tools.ts` tool logic — only the one advice string at line 34 changes.
- `server/src/memory/cloud/sync-daemon.ts:230` and `server/src/memory/cloud/cloud-sync.ts:77` — messages that still name the removed commands; follow-up (see Maintenance notes).
- `docs/license-activation.mdx`, `docs/README.md`, `server/docs/**` (generated, gitignored), `CHANGELOG.md`.

## Git workflow

- Branch: `advisor/004-strip-cloud-cli-and-docs` (or the operator's current branch if they say so).
- Commit style: Conventional Commits, imperative, ≤72 chars — e.g. `refactor(cli): remove the cloud command family and its docs`.
- One commit is fine (the deletion and the import/guard fixes must land together to keep the build green). Do NOT push or open a PR unless the operator instructed it.

## Steps

### Step 1: Remove the cloud dispatch from `server/src/command/cli.ts`

- Delete the import on line 48: `import { isCloudCommand, runCloudCommand } from './cli/cloud-cli.js';`
- Delete the block from the comment `// Cloud subcommands (login/link/project/config/push) are a distinct family ...` through the closing brace of `if (isCloudCommand(argv[0])) { ... }` (lines 817-827). Keep `reportCliRun(argv);` above it and `const portEnv = process.env[ReticleEnv.PORT];` below it.

**Verify**: `grep -nE "isCloudCommand|runCloudCommand|cloud-cli" server/src/command/cli.ts` → no matches.

### Step 2: Remove the cloud verbs and usage block from `server/src/command/cli/cli-parse.ts`

- In `CLI_USAGE`, delete the cloud section: lines 97-107, starting at `Cloud (link this project to Reticle; runs/flows recorded on the dashboard):` through the line ending `(read cloud state; regression exits 3 if any flow broke)` and its trailing blank line. The line after it (`'drive' shows the browser; ...`) stays.
- In `KNOWN_COMMANDS`, delete lines 181-193: the comment `// Cloud subcommands dispatch before the local parser but are still commands a human ran.` and the twelve entries from `'login',` through `'share',` inclusive. Do not remove `'doctor',`, `'setup',`, `'tutorial',`, `'help',` or any local command constant above.

**Verify**: `grep -nE "Cloud \(link|'login',|'logout',|'whoami',|'link',|'regression',|'share'," server/src/command/cli/cli-parse.ts` → no matches.

### Step 3: Delete the cloud CLI + auth modules and their dedicated tests

Delete these files (use `rm`; `git status` will show them as deleted):

```
server/src/command/cli/cloud-cli.ts
server/src/command/cli/cloud-login.ts
server/src/command/cli/cloud-kit.ts
server/src/command/cli/auth/cloud-keystore.ts
server/src/command/cli/auth/cloud-session.ts
server/src/command/cli/auth/device-flow.ts
server/src/command/cli/cloud-cli.test.ts
server/src/command/cli/cloud-cli-verbs.test.ts
server/src/command/cli/help-reaches-every-command.test.ts
```

The now-empty `server/src/command/cli/auth/` directory is removed with them.

**Verify**: `ls server/src/command/cli/cloud-cli.ts server/src/command/cli/cloud-login.ts server/src/command/cli/cloud-kit.ts server/src/command/cli/auth 2>&1` → each reports "No such file or directory".

### Step 4: Decouple `account-state.ts` from the deleted `cloud-kit.ts`

In `server/src/memory/cloud/account-state.ts`:

- Delete line 17: `import { SESSION_FILE } from '@/command/cli/cloud-kit.js';`
- Add a local constant next to the other module-level constants (after the imports), preserving the value:

```ts
/** `~/.reticle/session.json` — the sign-in session file. The name only; no CLI dependency. */
const SESSION_FILE = 'session.json';
```

**Verify**: `grep -rn "cloud-kit" server/src` → no matches.

### Step 5: Update the two tests/guards that assumed the cloud dispatch exists

- `server/src/command/cli/front-door.test.ts:93` — change

  ```ts
  const HELP_MUST_ANSWER = ['init', 'serve', 'status', 'link', 'push', 'runs'];
  ```

  to

  ```ts
  const HELP_MUST_ANSWER = ['init', 'serve', 'status'];
  ```

  (Leave the surrounding comment alone; it records the history of the `--help` bug and does no harm.)

- `server/src/guards/docs/guidance-commands-run.test.ts` —
  - delete the import `import { isCloudCommand } from '@/command/cli/cloud-cli.js';` (line 24);
  - delete the comment block and the two lines at 120-130:

  ```ts
  /*
   * Cloud subcommands dispatch BEFORE the typed parser, so the parser alone is not the oracle.
   * ...
   */
  if (isCloudCommand(inv.argv[0])) continue;
  ```

  leaving the loop body as:

  ```ts
  const parsed = parseCliArgs(inv.argv, RETICLE_DEFAULT_PORT);
  if ('error' === parsed.kind) {
    broken.push(`${inv.file}:${String(inv.line)} — \`${inv.raw.trim()}\` → ${parsed.message}`);
  }
  ```

**Verify**: `grep -rnE "isCloudCommand|runCloudCommand|cloud-cli" server/src` → no matches.

### Step 6: Reword the one guard-checked guidance string in `memory-tools.ts`

In `server/src/memory/recall/memory-tools.ts:34`, replace the `NOT_LINKED` advice string:

```ts
  [MemoryUnavailable.NOT_LINKED]:
    'this project is not linked to a Reticle workspace, so there is no shared memory to read. Run `npx @reticlehq/server login` in the project to link it.',
```

with:

```ts
  [MemoryUnavailable.NOT_LINKED]:
    'this project is not linked to a Reticle workspace, so there is no shared memory to read. Set RETICLE_CLOUD_URL and RETICLE_CLOUD_KEY to connect this project.',
```

(That env pair is the remaining supported path in `resolveCloudConfig`, `server/src/memory/cloud/cloud-sync.ts:40-46`.)

**Verify**: `grep -rn "npx @reticlehq/server login" server/src` → no matches.

### Step 7: Remove the docs page and its references

- Delete `docs/cli/cloud.mdx`.
- `docs/docs.json` — remove the `"cli/cloud"` entry (line 135) and the preceding comma so `"cli/help"` becomes the last page in the "CLI commands" group. The array must remain valid JSON.
- `docs/cli/help.mdx` — delete the cloud lines 58-65 inside the "Real capture" block (from `Cloud (link this project to Reticle Cloud; runs/flows recorded on the dashboard):` through `reticle runs | regression | share <runId> ...`), matching the removal from `CLI_USAGE` in Step 2. Leave the rest of the block intact.

**Verify**: `node -e "JSON.parse(require('fs').readFileSync('docs/docs.json','utf8')); console.log('ok')"` → prints `ok`. `grep -rnE "reticle login|reticle link|reticle whoami|reticle push|cli/cloud" docs README.md` → no matches.

### Step 8: Update the directory-reach registry for the removed `auth` directory

In `server/src/directory-reach.test.ts`, remove the stale `auth: ['machine', 'cloud'],` entry (line 435) and its two-line comment (about `reticle login` and the credential store). The guard's stale-entry check is what will tell you if another entry referenced the deleted directory — run the test to confirm.

**Verify**: `pnpm --filter @reticlehq/server exec vitest run src/directory-reach.test.ts` → all pass. (If it reports any other stale entry, remove only the entries the test names in its stale list.)

### Step 9: Build and run the full gates

Run in this order:

1. `pnpm build` → exit 0
2. `pnpm --filter @reticlehq/server exec vitest run src/command/cli/front-door.test.ts src/guards/docs/guidance-commands-run.test.ts src/directory-reach.test.ts src/orphan-modules.test.ts` → all pass
3. `pnpm lint:docs` → exit 0
4. `pnpm format:check` → exit 0 (if it fails on your edits, run `pnpm format` and re-run)
5. `pnpm verify` → exit 0

If `orphan-modules.test.ts` reports a new orphan: a module that no longer has a production importer after the deletions should be either deleted (if it is `command/cli/auth` leftover) or added to `DECLARED_UNWIRED` in `server/src/orphan-modules.test.ts` with a one-line reason — follow the test's message, do not silence it.

## Test plan

No new tests are written — this plan removes a feature and its tests:

- Deleted along with the feature: `cloud-cli.test.ts`, `cloud-cli-verbs.test.ts`, `help-reaches-every-command.test.ts`.
- Updated: `front-door.test.ts` (drop the three cloud entries from `HELP_MUST_ANSWER`), `guidance-commands-run.test.ts` (drop the cloud dispatch bypass; the parser is once again the only oracle), `directory-reach.test.ts` (drop the `auth` entry), `memory-tools.ts` advice string (keeps the guidance guard green).
- Regression proof: `pnpm --filter @reticlehq/server exec vitest run src/command/cli/front-door.test.ts` exercises the built CLI for the surviving commands (`init --help`, `serve --help`, `status --help` still exit 0); `pnpm verify` runs the full unit/guard suites.

## Done criteria

Machine-checkable. ALL must hold:

- [ ] the ten deleted files/dirs from Step 3 and Step 7 do not exist
- [ ] `grep -rnE "isCloudCommand|runCloudCommand|cloud-cli" server/src` returns no matches
- [ ] `grep -rn "cloud-kit" server/src` returns no matches
- [ ] `grep -nE "Cloud \(link|'login',|'logout',|'whoami',|'link',|'regression',|'share'," server/src/command/cli/cli-parse.ts` returns no matches
- [ ] `grep -rn "npx @reticlehq/server login" server/src` returns no matches
- [ ] `grep -rnE "reticle login|reticle link|reticle whoami|reticle push|cli/cloud" docs README.md` returns no matches
- [ ] `node -e "JSON.parse(require('fs').readFileSync('docs/docs.json','utf8'))"` exits 0
- [ ] `pnpm build` exits 0
- [ ] `pnpm verify` exits 0
- [ ] `pnpm lint:docs` exits 0
- [ ] `git status --short` shows only deletions/additions from the in-scope lists (plus `plans/README.md`)
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- Any excerpt in "Current state" does not match the live file (the codebase has drifted since this plan was written).
- `grep -rnE "isCloudCommand|runCloudCommand|cloud-cli" server/src` or `grep -rn "cloud-kit" server/src` still shows a match outside the files this plan lists — an unforeseen importer means the deletion boundary is wrong.
- `pnpm lint:docs` or `pnpm verify` reports a broken reference you cannot trace to the in-scope edits after one reasonable fix attempt.
- `server/src/orphan-modules.test.ts` reports an orphan whose module cannot be deleted without touching an out-of-scope file (for example, a kept cloud module that lost its last importer).
- A test asserts the literal text of an advice string you changed in Step 6 and you do not know which side is right — report instead of rewriting the test's intent.

## Maintenance notes

- **What remains and still names removed commands** (deliberately out of scope; a follow-up should address them one by one):
  - the HUD account menu copy in `adapters/realm/browser/src/presenter/presenter-account.ts:43-60` (`SIGNIN_COMMAND: 'reticle login'`, `SIGNIN_TITLE`, `LINK_HINT`, `LINK_COMMAND`, `SIGNOUT_TITLE`, `SIGNOUT_COMMAND`) and `adapters/realm/browser/src/presenter/chrome/presenter-report-copy.ts:90-94` (`LOCAL_ONLY_ACTION: 'reticle login'`, `UNLINKED_ACTION: 'reticle link'`), plus tests `presenter-report.test.ts:88-90` and `presenter-report-account.test.ts`;
  - `core/src/words/upgrade.ts:78` (`unlockedBy: 'Link a free Reticle Cloud account (reticle login), ...'`);
  - `server/src/memory/cloud/sync-daemon.ts:230` (a log fix hint naming `reticle link`) and `server/src/memory/cloud/cloud-sync.ts:77` (authorization label naming `reticle login`).
- **The cloud runtime is still alive without the CLI**: `.reticle/cloud.json` plus `~/.reticle/credentials.json`, or `RETICLE_CLOUD_URL` + `RETICLE_CLOUD_KEY` env vars, are resolved by `resolveProjectCloud` (`server/src/memory/cloud/cloud-config.ts:175`) and used by the sync daemon (`server/src/index.ts:682`), `reticle_memory`, flows' server verify, and the HUD account state. Removing those is a separate, larger plan.
- `docs/cli/help.mdx` duplicates the `CLI_USAGE` text; if a future CLI command is added or removed, update both (the docs-commands guard checks that documented commands run, so drift shows up as a red gate).
- `server/docs/` is regenerated from `docs/` by `scripts/pack-docs.mjs` at pack time and is gitignored; a locally stale `server/docs/cli/cloud.mdx` is harmless and will disappear on the next pack (do not commit it).
- `scripts/directory-reach.mjs` and `server/src/directory-reach.test.ts` track per-directory edges; if a later change removes another directory, remove its entry from `REACHES_FOR` in lockstep (the guard fails on stale entries).
