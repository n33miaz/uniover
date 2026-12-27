import { ECHO_LINGER_MS } from '../input/typed-echo';
import { LiveEcho } from './live-echo';

describe('LiveEcho', () => {
  let echo: LiveEcho;

  beforeEach(() => {
    vi.useFakeTimers();
    echo = new LiveEcho(() => undefined);
  });

  afterEach(() => vi.useRealTimers());

  const type = (insert: string) => echo.record((typed) => typed.edit({ erase: 0, insert }));
  const shown = () => echo.view().map((segment) => segment.value);

  it('starts empty and out of sight', () => {
    expect(shown()).toEqual([]);
    expect(echo.lingering()).toBe(false);
  });

  it('shows what was typed until the linger time after the last entry', () => {
    type('a');
    vi.advanceTimersByTime(ECHO_LINGER_MS - 1);
    type('b');
    vi.advanceTimersByTime(ECHO_LINGER_MS - 1);

    expect(shown()).toEqual(['ab']);
    expect(echo.lingering()).toBe(true);

    vi.advanceTimersByTime(1);

    expect(echo.lingering()).toBe(false);
    expect(shown()).toEqual(['ab']);
  });

  it('forgets the text and leaves the screen when cleared', () => {
    type('secret');
    echo.clear();

    expect(shown()).toEqual([]);
    expect(echo.lingering()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('drops the pending timer when stopped', () => {
    type('a');
    echo.stop();

    expect(vi.getTimerCount()).toBe(0);
  });
});
