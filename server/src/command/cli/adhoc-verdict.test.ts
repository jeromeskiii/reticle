/**
 * A verdict from the CLI, against the daemon that is already running.
 *
 * The dead end is not a defect in any tool — it is that the tools are not loaded in the client, and
 * there was no other supported way to reach a verdict from that state. The app is instrumented, the daemon is healthy, `doctor` shows a live connected page, and
 * the client (Codex, Cursor Cloud, Antigravity, Gemini CLI, or a Claude Code session whose MCP link
 * dropped) exposes no `reticle_*` tools, because they load only at client startup.
 *
 * `verify` then refused because the daemon owned the port — the normal state after a working
 * install. The other CLI verdict paths need saved flows, and a first-install project has none. And
 * our own guidance says never to stop the daemon, because that kills the agent's MCP link. So an
 * agent held a live, correctly-wired app and no path to a verdict short of a human restarting their
 * editor.
 */
import { describe, expect, it, vi } from 'vitest';
import { runAdhocVerdict, type ToolCaller } from './adhoc-verdict.js';
import { ReticleTool } from '@reticlehq/core';

/** A fake daemon: records what was asked, answers with the verdict it was given. */
function caller(verdict: unknown): { tool: ToolCaller; calls: { name: string; args: unknown }[] } {
  const calls: { name: string; args: unknown }[] = [];
  return {
    calls,
    tool: {
      call: (name, args) => {
        calls.push({ name, args });
        return Promise.resolve({ structuredContent: verdict });
      },
      close: () => Promise.resolve(),
    },
  };
}

const run = (verdict: unknown, over = {}) => {
  const c = caller(verdict);
  return runAdhocVerdict({
    port: 4400,
    url: 'http://localhost:3000/',
    predicate: { kind: 'text', contains: 'Dashboard' },
    connect: () => Promise.resolve(c.tool),
    ...over,
  }).then((result) => ({ result, calls: c.calls }));
};

describe('a one-shot verdict against the running daemon', () => {
  it('navigates first, then asserts', async () => {
    const { calls } = await run({ verified: 'yes' });
    expect(calls.map((c) => c.name)).toEqual([ReticleTool.NAVIGATE, ReticleTool.ASSERT]);
  });

  it('skips the navigation when no url is given, asserting where the session already is', async () => {
    const { calls } = await run({ verified: 'yes' }, { url: undefined });
    expect(calls.map((c) => c.name)).toEqual([ReticleTool.ASSERT]);
  });

  it('passes the predicate through untouched', async () => {
    const { calls } = await run({ verified: 'yes' });
    expect(calls[1]?.args).toEqual({ predicate: { kind: 'text', contains: 'Dashboard' } });
  });
});

describe('what the exit code means', () => {
  it('exits 0 only when the predicate was PROVED', async () => {
    expect((await run({ verified: 'yes' })).result.code).toBe(0);
  });

  it.each([
    ['no — the assertion failed', 'no'],
    ['unknown — Reticle could not tell what happened', 'unknown'],
    ['no-fault — nothing was declared to prove', 'no-fault'],
  ])('exits non-zero on %s', async (_label, verified) => {
    const { result } = await run({ verified });
    expect(
      result.code,
      'a CI step that treats "could not tell" as success is the false green this exists to prevent',
    ).not.toBe(0);
  });

  it('reports the verdict and its reason to the reader', async () => {
    const { result } = await run({ verified: 'no', verifiedReason: 'assertion_failed' });
    expect(result.lines.join('\n')).toContain('verified: no');
    expect(result.lines.join('\n')).toContain('assertion_failed');
  });
});

describe('when the daemon cannot be reached', () => {
  it('says so and exits non-zero, rather than reporting a pass', async () => {
    const { result } = await run({}, { connect: () => Promise.reject(new Error('ECONNREFUSED')) });
    expect(result.code).toBe(1);
    expect(result.lines.join('\n')).toContain('could not reach the daemon');
  });

  it('exits non-zero when the tool call itself throws', async () => {
    const tool: ToolCaller = {
      call: () => Promise.reject(new Error('tool exploded')),
      close: () => Promise.resolve(),
    };
    const { result } = await run({}, { connect: () => Promise.resolve(tool) });
    expect(result.code).toBe(1);
    expect(result.lines.join('\n')).toContain('tool exploded');
  });

  it('closes the connection even when the call failed', async () => {
    const close = vi.fn(() => Promise.resolve());
    const tool: ToolCaller = { call: () => Promise.reject(new Error('x')), close };
    await run({}, { connect: () => Promise.resolve(tool) });
    expect(close, 'a leaked SSE connection holds an agent slot on the daemon').toHaveBeenCalled();
  });
});

/**
 * `--session-id` was parsed, printed in the help, and dropped on the floor.
 *
 * `parseVerifySuffix` reads it and `cli-verify.ts` never passed it on, so with more than one tab
 * connected the command failed with "multiple sessions connected — pass sessionId to target one":
 * advice whose own remedy could not be followed through this path. Measured on a machine with three
 * live sessions, where it also silently graded against the wrong one.
 */
describe('the session a one-shot verdict targets', () => {
  it('pins both the navigate and the assert to the session it was given', async () => {
    const { calls } = await run({ verified: 'yes' }, { sessionId: 's-42' });
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect((call.args as { sessionId?: string }).sessionId).toBe('s-42');
    }
  });

  // Omitted means "whatever is connected", which is the single-session case and must stay untouched.
  it('sends no sessionId when none was asked for', async () => {
    const { calls } = await run({ verified: 'yes' });
    for (const call of calls) {
      expect((call.args as { sessionId?: string }).sessionId).toBeUndefined();
    }
  });
});

/**
 * The headline line disagreed with the body underneath it.
 *
 * `verdictOf` read `structuredContent` only. A daemon answering with the verdict as TEXT content
 * left it undefined, so the first line printed `verified: unknown` while the JSON below it said
 * `"verified":"no"` — two different answers to the one question, in one response. Observed against a
 * live daemon. The exit code was right either way, so this is legibility, not a false green.
 */
describe('a verdict carried as text, not structured content', () => {
  const textCaller = (payload: unknown): ToolCaller => ({
    call: () => Promise.resolve({ content: [{ type: 'text', text: JSON.stringify(payload) }] }),
    close: () => Promise.resolve(),
  });

  it('reads the verdict out of the text and agrees with itself', async () => {
    const result = await runAdhocVerdict({
      port: 4400,
      predicate: { kind: 'text', contains: 'x' },
      connect: () => Promise.resolve(textCaller({ verified: 'no', failureReason: 'it did not' })),
    });
    expect(result.lines[0]).toBe('verified: no');
    expect(result.code).toBe(1);
  });

  it('still exits 0 on a proved verdict that arrived as text', async () => {
    const result = await runAdhocVerdict({
      port: 4400,
      predicate: { kind: 'text', contains: 'x' },
      connect: () => Promise.resolve(textCaller({ verified: 'yes' })),
    });
    expect(result.lines[0]).toBe('verified: yes');
    expect(result.code).toBe(0);
  });

  // Text that is not a verdict at all must stay `unknown` rather than being read as one.
  it('leaves unparseable text as unknown', async () => {
    const result = await runAdhocVerdict({
      port: 4400,
      predicate: { kind: 'text', contains: 'x' },
      connect: () =>
        Promise.resolve({
          call: () => Promise.resolve({ content: [{ type: 'text', text: 'not json' }] }),
          close: () => Promise.resolve(),
        }),
    });
    expect(result.lines[0]).toBe('verified: unknown');
    expect(result.code).toBe(1);
  });
});

/**
 * The navigate reloads the page, and the assert right after it can land in the gap.
 *
 * `adhoc-verdict.daemon.test.ts` is the end-to-end proof on a real daemon (a real WebSocket drops
 * and re-HELLOs the way an SDK does across a reload). These pin the retry loop's decisions with a
 * fake clock: which refusals are worth another ask, which are answers, and what the budget bounds.
 */
describe('a reload that takes the session away between navigate and assert', () => {
  const transient = (message: string) => ({
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ error: message }) }],
  });

  function fakeClock(): {
    now: () => number;
    sleep: (ms: number) => Promise<void>;
    elapsed: () => number;
  } {
    let t = 0;
    return {
      now: () => t,
      sleep: (ms) => {
        t += ms;
        return Promise.resolve();
      },
      elapsed: () => t,
    };
  }

  it('retries a transient disconnect and returns the proof from the returning page', async () => {
    let attempts = 0;
    const tool: ToolCaller = {
      call: (name) => {
        if (name === ReticleTool.NAVIGATE) {
          return Promise.resolve({
            structuredContent: { ok: true, confirmed: true, sessionId: 's-page' },
          });
        }
        attempts += 1;
        return Promise.resolve(
          attempts < 3
            ? transient('session disconnected')
            : { structuredContent: { verified: 'yes' } },
        );
      },
      close: () => Promise.resolve(),
    };
    const time = fakeClock();
    const result = await runAdhocVerdict({
      port: 4400,
      url: 'http://localhost:3000/',
      predicate: { kind: 'text', contains: 'Dashboard' },
      connect: () => Promise.resolve(tool),
      now: time.now,
      sleep: time.sleep,
    });
    expect(result.code).toBe(0);
    expect(result.lines[0]).toBe('verified: yes');
    expect(attempts, 'one retry per interval until the page is back').toBe(3);
    expect(time.elapsed()).toBeGreaterThan(0);
  });

  it('retries a momentary empty session map too, not only a dropped socket', async () => {
    let attempts = 0;
    const tool: ToolCaller = {
      call: (name) => {
        if (name === ReticleTool.NAVIGATE) return Promise.resolve({});
        attempts += 1;
        return Promise.resolve(
          attempts < 2
            ? transient('no browser session connected, but one WAS connected earlier')
            : { structuredContent: { verified: 'yes' } },
        );
      },
      close: () => Promise.resolve(),
    };
    const time = fakeClock();
    const result = await runAdhocVerdict({
      port: 4400,
      url: 'http://localhost:3000/',
      predicate: { kind: 'text', contains: 'x' },
      connect: () => Promise.resolve(tool),
      sleep: time.sleep,
      now: time.now,
    });
    expect(result.code).toBe(0);
    expect(attempts).toBe(2);
  });

  it('gets the full retry window after navigate already spent its own arrival wait', async () => {
    let t = 0;
    let attempts = 0;
    const tool: ToolCaller = {
      call: (name) => {
        if (name === ReticleTool.NAVIGATE) {
          // Navigate exhausted its own wait and answered confirmed:false because the page was slow.
          t += 600;
          return Promise.resolve({
            structuredContent: { ok: true, confirmed: false, waitedMs: 600 },
          });
        }
        attempts += 1;
        return Promise.resolve(
          attempts < 2
            ? transient('no browser session connected')
            : { structuredContent: { verified: 'yes' } },
        );
      },
      close: () => Promise.resolve(),
    };
    const result = await runAdhocVerdict({
      port: 4400,
      url: 'http://localhost:3000/slow',
      predicate: { kind: 'text', contains: 'x' },
      timeoutMs: 500,
      connect: () => Promise.resolve(tool),
      now: () => t,
      sleep: (ms) => {
        t += ms;
        return Promise.resolve();
      },
    });
    expect(result.code).toBe(0);
    expect(attempts).toBe(2);
  });

  it('targets the session navigate saw arrive instead of the stale pinned id', async () => {
    const calls: { name: string; args: unknown }[] = [];
    const tool: ToolCaller = {
      call: (name, args) => {
        calls.push({ name, args });
        if (name === ReticleTool.NAVIGATE) {
          return Promise.resolve({
            structuredContent: { ok: true, confirmed: true, sessionId: 's-new' },
          });
        }
        return Promise.resolve({ structuredContent: { verified: 'yes' } });
      },
      close: () => Promise.resolve(),
    };
    await runAdhocVerdict({
      port: 4400,
      url: 'http://localhost:3000/dashboard',
      predicate: { kind: 'text', contains: 'x' },
      sessionId: 's-old',
      connect: () => Promise.resolve(tool),
      sleep: fakeClock().sleep,
      now: fakeClock().now,
    });
    expect(calls[0]?.args).toMatchObject({ sessionId: 's-old' });
    expect(calls[1]?.args, 'the returning session is the one navigate named').toMatchObject({
      sessionId: 's-new',
    });
  });

  it('reads an arrival carried as text, not structured content', async () => {
    const calls: { name: string; args: unknown }[] = [];
    const tool: ToolCaller = {
      call: (name, args) => {
        calls.push({ name, args });
        if (name === ReticleTool.NAVIGATE) {
          return Promise.resolve({
            content: [
              {
                type: 'text',
                text: JSON.stringify({ ok: true, confirmed: true, sessionId: 's-new' }),
              },
            ],
          });
        }
        return Promise.resolve({ structuredContent: { verified: 'yes' } });
      },
      close: () => Promise.resolve(),
    };
    await runAdhocVerdict({
      port: 4400,
      url: 'http://localhost:3000/dashboard',
      predicate: { kind: 'text', contains: 'x' },
      connect: () => Promise.resolve(tool),
      sleep: fakeClock().sleep,
      now: fakeClock().now,
    });
    expect(calls[1]?.args).toMatchObject({ sessionId: 's-new' });
  });

  it('gives up at the budget rather than retrying a page that never comes back', async () => {
    let attempts = 0;
    const tool: ToolCaller = {
      call: (name) => {
        if (name === ReticleTool.NAVIGATE) return Promise.resolve({});
        attempts += 1;
        return Promise.resolve(transient("no connected session with id 's-old'"));
      },
      close: () => Promise.resolve(),
    };
    const time = fakeClock();
    const result = await runAdhocVerdict({
      port: 4400,
      url: 'http://localhost:3000/',
      predicate: { kind: 'text', contains: 'x' },
      timeoutMs: 500,
      connect: () => Promise.resolve(tool),
      now: time.now,
      sleep: time.sleep,
    });
    expect(result.code).toBe(1);
    expect(result.lines.join('\n')).toContain('verified: unknown');
    expect(attempts).toBeGreaterThan(1);
    expect(time.elapsed(), 'the retries spend the budget, never run past it').toBe(500);
  });

  const notTransient: [string, unknown][] = [
    [
      'a failed predicate',
      { structuredContent: { verified: 'no', verifiedReason: 'assertion_failed' } },
    ],
    [
      'a refusal that is not about the reload',
      {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ error: 'invalid predicate' }) }],
      },
    ],
  ];
  it.each(notTransient)('does not retry %s', async (_label, answer) => {
    let attempts = 0;
    const tool: ToolCaller = {
      call: (name) => {
        if (name === ReticleTool.NAVIGATE) return Promise.resolve({});
        attempts += 1;
        return Promise.resolve(answer);
      },
      close: () => Promise.resolve(),
    };
    const result = await runAdhocVerdict({
      port: 4400,
      url: 'http://localhost:3000/',
      predicate: { kind: 'text', contains: 'x' },
      connect: () => Promise.resolve(tool),
      sleep: fakeClock().sleep,
      now: fakeClock().now,
    });
    expect(result.code).toBe(1);
    expect(attempts).toBe(1);
  });
});
