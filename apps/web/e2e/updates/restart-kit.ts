import { ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';

const DIST = resolve(process.env['UPDATE_E2E_DIST'] ?? 'dist/web/browser');
/** The new worker stores the whole shell (more than 200 files) before it can take over. */
export const SWITCH_TIMEOUT_MS = 45_000;

/** A command that reached the PC or the TV, and the instance of the server that carried it. */
interface Delivered {
  readonly path: string;
  readonly body: Record<string, unknown> | null;
  readonly instance: number;
}

interface ServerState {
  readonly instance: number;
  readonly held: number;
  readonly streams: number;
  readonly streamsOpened: number;
  readonly delivered: readonly Delivered[];
  /** Commands that the device had already done and only answered again. */
  readonly repeated: number;
}

export interface RestartServer {
  readonly origin: string;
  /** Asks the control port (see `restart-server.mjs`) and answers the state. */
  ask(path?: string): Promise<ServerState>;
}

/** One server for the file, back to its first state before each test. */
export function useRestartServer(): RestartServer {
  let child: ChildProcess;
  let origin = '';
  let control = '';
  const ask = async (path = '/state') =>
    (await (await fetch(`${control}${path}`)).json()) as ServerState;

  test.beforeAll(async () => {
    // Making version `b` copies the whole build. It goes to the output folder, which Playwright empties at each run.
    test.setTimeout(180_000);
    const next = join(test.info().project.outputDir, `next-version-${randomUUID()}`);
    child = spawn(process.execPath, ['e2e/updates/restart-server.mjs', DIST, next], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const ready = await new Promise<string>((done, fail) => {
      child.on('error', fail);
      child.on('exit', (code) => fail(new Error(`the server ended with ${code}`)));
      createInterface({ input: child.stdout! }).once('line', done);
    });
    const info = JSON.parse(ready) as { port: number; control: number };
    origin = `http://localhost:${info.port}`;
    control = `http://localhost:${info.control}`;
  });
  test.afterAll(() => {
    child?.removeAllListeners('exit');
    child?.kill();
  });
  test.beforeEach(async () => {
    await ask('/reset');
  });
  return {
    get origin() {
      return origin;
    },
    ask,
  };
}

interface PageMark {
  __samePage?: boolean;
  __said?: string[];
}

/** From here on a reload is noticed, and every new line of text on the screen is kept, even one that lasts a frame. */
export async function markPage(page: Page): Promise<void> {
  await page.evaluate(() => {
    const mark = window as unknown as PageMark;
    mark.__samePage = true;
    mark.__said = [];
    const known = new Set(document.body.innerText.split('\n'));
    const look = () => {
      for (const line of document.body.innerText.split('\n')) {
        if (!line.trim() || known.has(line)) continue;
        known.add(line);
        mark.__said!.push(line);
      }
      requestAnimationFrame(look);
    };
    look();
  });
}

/** The page of `markPage` is still the one on the screen: it was not reloaded. */
export const samePage = (page: Page) =>
  page.evaluate(() => (window as unknown as PageMark).__samePage === true).catch(() => false);
export const said = (page: Page) =>
  page.evaluate(() => (window as unknown as PageMark).__said ?? []);

/** The opening is over: the skeleton no longer covers the screen. */
export const uncovered = (page: Page) =>
  expect(page.locator('app-update-skeleton .ui-skeleton')).toHaveCount(0);
