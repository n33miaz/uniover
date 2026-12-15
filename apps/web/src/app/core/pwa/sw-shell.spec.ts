import { askWorkerServesShell } from './ask-worker-shell';
import { installFakeMessageChannel } from './sw-clients-test-kit';
import {
  SHELL_QUERY_MESSAGE,
  SHELL_QUERY_TIMEOUT_MS,
  SHELL_REPLY,
  answerShellQuery,
  precachedPaths,
} from './sw-shell';

describe('sw-shell: a página aberta é da versão do worker?', () => {
  const paths = precachedPaths(
    ['main-AAAA1111.js', { url: 'polyfills-BBBB2222.js' }, { url: '/tv/' }],
    'https://app.test/sw.js',
  );

  function answer(scripts: unknown): boolean | undefined {
    let reply: { serves: boolean } | undefined;
    answerShellQuery(paths, scripts, { postMessage: (message) => (reply = message) });
    return reply?.serves;
  }

  it('resolves each precache entry to its path', () => {
    expect([...paths]).toEqual(['/main-AAAA1111.js', '/polyfills-BBBB2222.js', '/tv/']);
  });

  it('serves the page when every module script of its HTML is in the precache', () => {
    expect(answer(['/main-AAAA1111.js', '/polyfills-BBBB2222.js'])).toBe(true);
  });

  it('does not serve a page of another build (any script missing)', () => {
    expect(answer(['/main-CCCC3333.js', '/polyfills-BBBB2222.js'])).toBe(false);
  });

  it('does not serve on an empty or malformed list', () => {
    expect(answer([])).toBe(false);
    expect(answer(undefined)).toBe(false);
    expect(answer([42])).toBe(false);
  });

  it('answers nothing without a reply port', () => {
    expect(() => answerShellQuery(paths, ['/main-AAAA1111.js'], undefined)).not.toThrow();
  });
});

describe('askWorkerServesShell (na página)', () => {
  let restore: () => void;

  beforeEach(() => (restore = installFakeMessageChannel()));
  afterEach(() => {
    restore();
    vi.useRealTimers();
  });

  /** Um worker que responde como o de verdade, a partir da própria lista. */
  function worker(list: string[] | null) {
    const asked = vi.fn();
    return {
      asked,
      postMessage(message: { type: string; scripts: unknown }, transfer: unknown[]) {
        asked(message);
        if (list === null) return;
        answerShellQuery(
          new Set(list),
          message.scripts,
          transfer[0] as { postMessage(data: unknown): void },
        );
      },
    };
  }

  it('asks with the page scripts and says yes when the worker keeps them all', async () => {
    const answering = worker(['/main-A.js']);
    expect(await askWorkerServesShell(window, answering, ['/main-A.js'])).toBe(true);
    expect(answering.asked).toHaveBeenCalledWith({
      type: SHELL_QUERY_MESSAGE,
      scripts: ['/main-A.js'],
    });
  });

  it('says no when the worker is of another version', async () => {
    expect(await askWorkerServesShell(window, worker(['/main-B.js']), ['/main-A.js'])).toBe(false);
  });

  it('says no when the worker does not answer in time', async () => {
    vi.useFakeTimers();
    let result: boolean | undefined;
    void askWorkerServesShell(window, worker(null), ['/main-A.js']).then((v) => (result = v));
    await vi.advanceTimersByTimeAsync(SHELL_QUERY_TIMEOUT_MS - 1);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toBe(false);
  });

  it('says no on a malformed answer, a worker that throws or a page without module scripts', async () => {
    const odd = {
      postMessage: (_m: unknown, transfer: unknown[]) =>
        (transfer[0] as { postMessage(data: unknown): void }).postMessage({ type: SHELL_REPLY }),
    };
    expect(await askWorkerServesShell(window, odd, ['/main-A.js'])).toBe(false);
    const broken = {
      postMessage: () => {
        throw new Error('gone');
      },
    };
    expect(await askWorkerServesShell(window, broken, ['/main-A.js'])).toBe(false);
    const never = worker(['/main-A.js']);
    expect(await askWorkerServesShell(window, never, [])).toBe(false);
    expect(never.asked).not.toHaveBeenCalled();
  });
});
