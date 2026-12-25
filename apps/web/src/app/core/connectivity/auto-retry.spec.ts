import { HttpErrorResponse } from '@angular/common/http';
import { networkProblem } from '../auth/api-problem';
import { QUIET_DROP_MS, RETRY_PAUSES_MS } from '../status/quiet-drop';
import { AutoRetry } from './auto-retry';

const FIRST_PAUSE = RETRY_PAUSES_MS[0];
const LAST_PAUSE = RETRY_PAUSES_MS[RETRY_PAUSES_MS.length - 1];
const answered = (status: number) => new HttpErrorResponse({ status });

describe('AutoRetry', () => {
  let visibility: DocumentVisibilityState;
  let graceActive: boolean;
  let endGrace: (() => void) | null;
  let tries: number;
  let retry: AutoRetry;

  beforeEach(() => {
    vi.useFakeTimers();
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    graceActive = false;
    endGrace = null;
    tries = 0;
    retry = new AutoRetry(
      {
        active: () => graceActive,
        afterEnd: (action) => {
          endGrace = action;
          return () => (endGrace = null);
        },
      },
      () => tries++,
    );
  });

  afterEach(() => {
    retry.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    ['no answer', networkProblem()],
    ['502', answered(502)],
    ['503', answered(503)],
    ['504', answered(504)],
  ])('%s: tries again with growing pauses', (_, error) => {
    RETRY_PAUSES_MS.forEach((pause, at) => {
      expect(retry.failed(error)).toBe(false);
      vi.advanceTimersByTime(pause - 1);
      expect(tries).toBe(at);
      vi.advanceTimersByTime(1);
      expect(tries).toBe(at + 1);
    });
  });

  it.each([400, 401, 403, 404, 409, 422, 429, 500])(
    'an answer a new try does not change (%i) is not repeated, and cancels the try already planned',
    (status) => {
      retry.failed(answered(503));
      retry.failed(answered(status));
      expect(retry.silent).toBe(false);
      vi.advanceTimersByTime(LAST_PAUSE * 2);
      expect(tries).toBe(0);
    },
  );

  it('stays silent only while the drop is recent, and success starts the count and the pauses again', () => {
    retry.failed(answered(503));
    expect(retry.silent).toBe(true);
    vi.advanceTimersByTime(QUIET_DROP_MS);
    retry.failed(answered(503));
    expect(retry.silent).toBe(false);

    retry.stop();
    tries = 0;
    vi.advanceTimersByTime(LAST_PAUSE);
    expect(tries).toBe(0);
    retry.failed(answered(503));
    expect(retry.silent).toBe(true);
    vi.advanceTimersByTime(FIRST_PAUSE);
    expect(tries).toBe(1);
  });

  it('no answer right after the return to the app waits for the end of the grace period', () => {
    graceActive = true;
    expect(retry.failed(networkProblem())).toBe(true);
    vi.advanceTimersByTime(LAST_PAUSE);
    expect(tries).toBe(0);
    endGrace!();
    expect(tries).toBe(1);
  });

  it('a hidden page tries nothing', () => {
    retry.failed(answered(503));
    visibility = 'hidden';
    vi.advanceTimersByTime(LAST_PAUSE * 2);
    expect(tries).toBe(0);
  });

  it('closed, it cancels what was planned and plans nothing more', () => {
    retry.failed(answered(503));
    retry.close();
    retry.failed(answered(503));
    graceActive = true;
    retry.failed(networkProblem());
    expect(endGrace).toBeNull();
    vi.advanceTimersByTime(LAST_PAUSE * 2);
    expect(tries).toBe(0);
  });
});
