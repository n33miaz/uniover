import { askWorkerForOtherWindows } from './ask-worker-windows';
import { installFakeMessageChannel } from './sw-clients-test-kit';

// The count, malformed replies, the default deadline and a failed send are covered in sw-clients.spec.ts.
describe('askWorkerForOtherWindows without a usable answer', () => {
  let restore: () => void;

  beforeEach(() => (restore = installFakeMessageChannel()));
  afterEach(() => {
    restore();
    vi.useRealTimers();
  });

  it('does not know, and does not ask, when the browser refuses to open a channel', async () => {
    const refusing = vi.fn(function () {
      throw new Error('refused');
    });
    Object.defineProperty(window, 'MessageChannel', { value: refusing, configurable: true });
    const worker = { postMessage: vi.fn() };
    expect(await askWorkerForOtherWindows(window, worker)).toBeNull();
    expect(refusing).toHaveBeenCalledOnce();
    expect(worker.postMessage).not.toHaveBeenCalled();
  });

  it('gives up at the deadline of the caller', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const worker = { postMessage: vi.fn() };
    const settled = vi.fn();
    const asked = askWorkerForOtherWindows(window, worker, 50);
    void asked.then(settled);

    await vi.advanceTimersByTimeAsync(49);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await asked).toBeNull();
  });
});
