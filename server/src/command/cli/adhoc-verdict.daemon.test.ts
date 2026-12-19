/**
 * The one-shot verdict survives the reload it triggers.
 *
 * `adhoc-verdict.test.ts` injects a fake `ToolCaller`, so every call resolves synchronously against
 * whatever verdict the test handed it. It cannot see what happens between the navigate and the
 * assert on a real daemon: `reticle_navigate` reloads the page, the page's SDK socket closes, and
 * for a window the daemon holds no live session at all. The very next tool call — the assert —
 * lands in that window and is refused ("no browser session connected" or "session disconnected"),
 * turning a perfectly healthy page into `verified: unknown`.
 *
 * So this drives the REAL thing: a real daemon (`startDaemon`), the real MCP SSE transport
 * (`runAdhocVerdict` with no injected connect), and a real WebSocket browser stand-in that drops
 * its socket on NAVIGATE and re-HELLOs after the reload. The fix is in the sequence's behaviour
 * across that gap, which is exactly the part a mocked caller cannot exercise.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as net from 'node:net';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import {
  LOOPBACK_HOST,
  MessageKind,
  RETICLE_PROTOCOL_VERSION,
  RETICLE_WS_PATH,
  ReticleCommand,
} from '@reticlehq/core';
import { startDaemon, type RunningServer } from '@/index.js';
import { removeTempDir } from '@/machine/temp-dir.js';
import { runAdhocVerdict } from './adhoc-verdict.js';

const TOKEN = 'adhoc-verdict-daemon-test-token';
const SESSION_ID = 's-page';
const APP_URL = 'http://localhost:3000/';
const RELOAD_MS = 300;

/** A port the OS just handed out and we immediately released — free for the daemon to bind. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, LOOPBACK_HOST, () => {
      const address = probe.address();
      if (null === address || 'string' === typeof address) {
        reject(new Error('expected a TCP address'));
        return;
      }
      const { port } = address;
      probe.close(() => resolve(port));
    });
  });
}

/**
 * A browser SDK stand-in that behaves like a real page across a reload.
 *
 * It answers NAVIGATE the way the real SDK does — `window.location.assign(url)` followed by
 * `{ ok: true }` — and then does what the browser does next: tears the old document down (closes
 * the socket) and, after the dev server has served the new document, sends a fresh HELLO. The
 * session id survives the reload via sessionStorage, so the returning page claims the same id.
 */
class ReloadingBrowser {
  /** Which connection generation each MATCH landed on — 1 is the document that was replaced. */
  readonly matchGenerations: number[] = [];
  readonly #port: number;
  readonly #reloadMs: number;
  #socket: WebSocket | undefined;
  #reconnect: ReturnType<typeof setTimeout> | undefined;
  #generation = 0;
  #closed = false;

  constructor(port: number, reloadMs = RELOAD_MS) {
    this.#port = port;
    this.#reloadMs = reloadMs;
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(
        `ws://${LOOPBACK_HOST}:${String(this.#port)}${RETICLE_WS_PATH}`,
        // A page on localhost is a loopback origin, which the bridge accepts.
        { origin: 'http://localhost' },
      );
      this.#socket = socket;
      socket.once('error', reject);
      socket.once('open', () => {
        socket.off('error', reject);
        this.#hello(socket);
        resolve();
      });
      socket.on('message', (raw) => this.#onMessage(socket, raw));
      socket.on('close', () => {
        if (this.#socket === socket) this.#socket = undefined;
      });
    });
  }

  /** Stop the reconnect timer and close whatever socket is open. */
  close(): void {
    this.#closed = true;
    if (this.#reconnect !== undefined) clearTimeout(this.#reconnect);
    this.#reconnect = undefined;
    this.#socket?.close();
    this.#socket = undefined;
  }

  #hello(socket: WebSocket): void {
    this.#generation += 1;
    socket.send(
      JSON.stringify({
        kind: MessageKind.HELLO,
        protocolVersion: RETICLE_PROTOCOL_VERSION,
        sessionId: SESSION_ID,
        url: APP_URL,
        title: 'Dashboard',
        adapters: [],
        token: TOKEN,
      }),
    );
  }

  #onMessage(socket: WebSocket, raw: WebSocket.RawData): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse((raw as Buffer).toString('utf8')) as Record<string, unknown>;
    } catch {
      return;
    }
    if (message['kind'] !== MessageKind.COMMAND) return;
    const id = message['id'] as string;
    const name = message['name'] as string;
    const args = (message['args'] ?? {}) as Record<string, unknown>;

    if (name === ReticleCommand.NAVIGATE) {
      // The real SDK returns before the page unloads; the reload then destroys this socket.
      this.#reply(socket, id, { ok: true, url: args['url'] });
      this.#reload();
      return;
    }
    if (name === ReticleCommand.MATCH) {
      this.matchGenerations.push(this.#generation);
      this.#reply(socket, id, {
        matched: true,
        count: 1,
        elements: [
          {
            ref: 'e1',
            role: 'heading',
            name: 'Dashboard',
            text: 'Dashboard',
            states: ['visible'],
            visible: true,
          },
        ],
      });
      return;
    }
    // The daemon pushes FLOWS on session-ready; anything else this test did not model is accepted.
    this.#reply(socket, id, { ok: true });
  }

  #reply(socket: WebSocket, id: string, result: unknown): void {
    socket.send(JSON.stringify({ kind: MessageKind.COMMAND_RESULT, id, ok: true, result }));
  }

  #reload(): void {
    if (this.#closed) return;
    const current = this.#socket;
    this.#socket = undefined;
    // Tear the old document down, then serve the new one a moment later.
    current?.close();
    this.#reconnect = setTimeout(() => {
      this.#reconnect = undefined;
      if (this.#closed) return;
      void this.connect();
    }, this.#reloadMs);
  }
}

describe('a one-shot verdict across a page reload (real daemon)', () => {
  let server: RunningServer | undefined;
  let browser: ReloadingBrowser | undefined;
  let root: string | undefined;

  afterEach(async () => {
    browser?.close();
    browser = undefined;
    await server?.close();
    server = undefined;
    if (root !== undefined) await removeTempDir(join(root, '..'));
    root = undefined;
  });

  it('waits out the reload and proves the predicate on the returning page', async () => {
    const port = await freePort();
    const dir = await mkdtemp(join(tmpdir(), 'reticle-adhoc-verdict-'));
    root = join(dir, '.reticle');
    server = await startDaemon({
      port,
      host: LOOPBACK_HOST,
      token: TOKEN,
      reticleRoot: root,
      pairingTokenDir: root,
    });
    browser = new ReloadingBrowser(port);
    await browser.connect();

    // Wait until the daemon has registered the page before asking for a verdict.
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 5_000;
      const tick = (): void => {
        if (server !== undefined && server.bridge.sessions.get(SESSION_ID) !== undefined) {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error('the fake browser never registered with the daemon'));
          return;
        }
        setTimeout(tick, 10);
      };
      tick();
    });

    const verdict = await runAdhocVerdict({
      port,
      url: APP_URL,
      predicate: { kind: 'text', contains: 'Dashboard' },
      token: TOKEN,
    });

    expect(
      verdict.code,
      `a healthy page that merely reloaded must not be reported as unverifiable:\n${verdict.lines.join('\n')}`,
    ).toBe(0);
    expect(verdict.lines.join('\n')).toContain('verified: yes');
    // The assertion really ran on the returning document (generation 2), not on the one that went away.
    expect(browser.matchGenerations.some((generation) => generation > 1)).toBe(true);
  });
});
