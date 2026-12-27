import { askWorkerServesShell } from './ask-worker-shell';
import { SHELL_REPLY } from './sw-shell';
import { installFakeMessageChannel } from './sw-clients-test-kit';

// The answers of a real worker, the default deadline and a failed send are covered in sw-shell.spec.ts.
describe('askWorkerServesShell without a usable answer', () => {
  const SCRIPTS = ['/main-A.js'];
  let restore: () => void;

  beforeEach(() => (restore = installFakeMessageChannel()));
  afterEach(() => {
    restore();
    vi.useRealTimers();
  });

  function workerAnswering(reply: unknown) {
    return {
      postMessage: (_message: unknown, transfer: Transferable[]) =>
        (transfer[0] as MessagePort).postMessage(reply),
    };
  }

  it('says no, without asking, in a browser without MessageChannel', async () => {
    Object.defineProperty(window, 'MessageChannel', { value: undefined, configurable: true });
    const worker = { postMessage: vi.fn() };
    expect(await askWorkerServesShell(window, worker, SCRIPTS)).toBe(false);
    expect(worker.postMessage).not.toHaveBeenCalled();
  });

  it('says no, without asking, when the browser refuses to open a channel', async () => {
    const refusing = vi.fn(function () {
      throw new Error('refused');
    });
    Object.defineProperty(window, 'MessageChannel', { value: refusing, configurable: true });
    const worker = { postMessage: vi.fn() };
    expect(await askWorkerServesShell(window, worker, SCRIPTS)).toBe(false);
    expect(refusing).toHaveBeenCalledOnce();
    expect(worker.postMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['is empty', null],
    ['is of another kind', { type: 'OTHER', serves: true }],
    ['says yes with something other than true', { type: SHELL_REPLY, serves: 'true' }],
  ])('says no when the reply %s', async (_name, reply) => {
    expect(await askWorkerServesShell(window, workerAnswering(reply), SCRIPTS)).toBe(false);
  });

  it('gives up at the deadline of the caller', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const worker = { postMessage: vi.fn() };
    const settled = vi.fn();
    const asked = askWorkerServesShell(window, worker, SCRIPTS, 50);
    void asked.then(settled);

    await vi.advanceTimersByTimeAsync(49);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await asked).toBe(false);
  });
});
