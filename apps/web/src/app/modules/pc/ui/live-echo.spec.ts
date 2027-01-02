import { ECHO_LINGER_MS, type TypedEcho } from '../input/typed-echo';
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

  describe('holding the place of a text on its way', () => {
    const entry = (insert: string) => (typed: TypedEcho) => typed.edit({ erase: 0, insert });

    it('shows it only when it was sent, and what was typed meanwhile after it', () => {
      type('a');
      const settle = echo.hold();
      type('c');
      expect(shown()).toEqual(['a']);
      settle(entry('b'));
      expect(shown()).toEqual(['abc']);
    });

    it('a text that was not sent leaves no trace, and the rest shows', () => {
      const settle = echo.hold();
      type('c');
      settle(null);
      expect(shown()).toEqual(['c']);
    });

    it('two on their way keep their order', () => {
      const first = echo.hold();
      const second = echo.hold();
      second(entry('b'));
      expect(shown()).toEqual([]);
      first(entry('a'));
      expect(shown()).toEqual(['ab']);
    });

    it('one that ends after a clear shows nothing', () => {
      const settle = echo.hold();
      echo.clear();
      type('new');
      settle(entry('secret'));
      expect(shown()).toEqual(['new']);
    });
  });
});
