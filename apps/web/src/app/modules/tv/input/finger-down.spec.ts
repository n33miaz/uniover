import { TestBed } from '@angular/core/testing';
import { DOCUMENT } from '@angular/common';
import { EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { FingerDown, FINGER_DOWN_MAX_MS } from './finger-down';

describe('FingerDown', () => {
  let unsaved: UnsavedWork;
  let document: Document;

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    TestBed.configureTestingModule({
      providers: [UnsavedWork, FingerDown],
    });
    unsaved = TestBed.inject(UnsavedWork);
    document = TestBed.inject(DOCUMENT);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function createInstance(): FingerDown {
    return TestBed.inject(FingerDown);
  }

  it('initially does not report live unsaved work before begin()', () => {
    createInstance();
    expect(unsaved.reasons()).not.toContain('live');
  });

  it('after begin(), reports live unsaved work while elapsed time is below FINGER_DOWN_MAX_MS', () => {
    const instance = createInstance();
    instance.begin();

    expect(unsaved.reasons()).toContain('live');

    vi.advanceTimersByTime(30_000);
    expect(unsaved.reasons()).toContain('live');

    vi.advanceTimersByTime(20_000);
    expect(unsaved.reasons()).toContain('live');
  });

  it('stops reporting live unsaved work once elapsed time reaches FINGER_DOWN_MAX_MS', () => {
    const instance = createInstance();
    instance.begin();

    vi.advanceTimersByTime(FINGER_DOWN_MAX_MS - 1);
    expect(unsaved.reasons()).toContain('live');

    vi.advanceTimersByTime(1);
    expect(unsaved.reasons()).not.toContain('live');
  });

  it('end() clears the active state and removes both visibilitychange and pagehide listeners', () => {
    const instance = createInstance();
    instance.begin();
    expect(unsaved.reasons()).toContain('live');

    const visibilitySpy = vi.spyOn(document, 'removeEventListener');
    const pageHideSpy = vi.spyOn(window, 'removeEventListener');

    instance.end();

    expect(unsaved.reasons()).not.toContain('live');
    expect(visibilitySpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    expect(pageHideSpy).toHaveBeenCalledWith('pagehide', expect.any(Function));
  });

  it('dispatching visibilitychange when document.visibilityState === "hidden" ends the press', () => {
    const instance = createInstance();
    instance.begin();
    expect(unsaved.reasons()).toContain('live');

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));

    expect(unsaved.reasons()).not.toContain('live');
  });

  it('dispatching visibilitychange when document.visibilityState === "visible" keeps the press active', () => {
    const instance = createInstance();
    instance.begin();
    expect(unsaved.reasons()).toContain('live');

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));

    expect(unsaved.reasons()).toContain('live');
  });

  it('dispatching pagehide on window ends the press', () => {
    const instance = createInstance();
    instance.begin();
    expect(unsaved.reasons()).toContain('live');

    window.dispatchEvent(new Event('pagehide'));

    expect(unsaved.reasons()).not.toContain('live');
  });

  it('destroying the injector / component triggers DestroyRef.onDestroy and clears the active press and listeners', () => {
    const register = vi.spyOn(unsaved, 'register');
    const host = createEnvironmentInjector([FingerDown], TestBed.inject(EnvironmentInjector));
    const instance = host.get(FingerDown);
    // Destroying also takes the source out of `unsaved`, so only the source itself tells that the press ended.
    const isPressed = register.mock.calls[0][0];

    const addToDocument = vi.spyOn(document, 'addEventListener');
    const addToWindow = vi.spyOn(window, 'addEventListener');
    instance.begin();
    expect(isPressed()).toBe(true);
    expect(unsaved.reasons()).toContain('live');
    expect(addToDocument).toHaveBeenCalledExactlyOnceWith('visibilitychange', expect.any(Function));
    expect(addToWindow).toHaveBeenCalledExactlyOnceWith('pagehide', expect.any(Function));

    const removeFromDocument = vi.spyOn(document, 'removeEventListener');
    const removeFromWindow = vi.spyOn(window, 'removeEventListener');

    host.destroy();

    expect(isPressed()).toBe(false);
    expect(unsaved.reasons()).not.toContain('live');
    expect(removeFromDocument).toHaveBeenCalledWith(...addToDocument.mock.calls[0]);
    expect(removeFromWindow).toHaveBeenCalledWith(...addToWindow.mock.calls[0]);
  });

  it('does not wait forever for a press that never ends', async () => {
    const instance = createInstance();
    instance.begin();
    expect(unsaved.reasons()).toContain('live');

    await vi.advanceTimersByTimeAsync(FINGER_DOWN_MAX_MS - 100);
    expect(unsaved.reasons()).toContain('live');

    await vi.advanceTimersByTimeAsync(200);
    expect(unsaved.reasons()).not.toContain('live');
  });
});
