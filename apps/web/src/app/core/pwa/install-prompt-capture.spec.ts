import { DOCUMENT } from '@angular/common';
import { Injector } from '@angular/core';
import {
  INSTALL_INTENT_KEY,
  INSTALL_MARKER_PARAM,
  InstallPromptCapture,
} from './install-prompt-capture';

class FakeWindow extends EventTarget {
  readonly location: { href: string };
  readonly history = { state: null, replaceState: vi.fn() };
  readonly sessionStorage?: Pick<Storage, 'getItem' | 'removeItem'>;

  constructor(search = '', sessionStorage?: Pick<Storage, 'getItem' | 'removeItem'>) {
    super();
    this.location = { href: `https://example.test/treino/${search}` };
    this.sessionStorage = sessionStorage;
  }
}

function create(defaultView: FakeWindow | null) {
  const injector = Injector.create({
    providers: [InstallPromptCapture, { provide: DOCUMENT, useValue: { defaultView } }],
  });
  return { injector, capture: injector.get(InstallPromptCapture) };
}

describe('InstallPromptCapture', () => {
  it.each([
    ['beforeinstallprompt', 'onPrompt'],
    ['appinstalled', 'onInstalled'],
  ] as const)('replays %s to a listener added after it arrived', (type, subscribe) => {
    const win = new FakeWindow();
    const { capture } = create(win);
    capture.start();
    win.dispatchEvent(new Event(type, { cancelable: true }));
    const listener = vi.fn();

    capture[subscribe](listener);

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('does nothing without a window', () => {
    const { injector, capture } = create(null);

    capture.start();

    expect(capture.requestedOnLoad()).toBe(false);
    expect(() => injector.destroy()).not.toThrow();
  });

  it('rejects an empty marker even when the stored intent is empty too', () => {
    const win = new FakeWindow(`?${INSTALL_MARKER_PARAM}=`, {
      getItem: (key) => (key === INSTALL_INTENT_KEY ? '' : null),
      removeItem: vi.fn(),
    });
    const { capture } = create(win);

    capture.start();

    expect(capture.requestedOnLoad()).toBe(false);
    expect(win.history.replaceState).toHaveBeenCalledWith(null, '', '/treino/');
  });

  it('keeps listening when session storage is blocked', () => {
    const blocked = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    const win = new FakeWindow(`?${INSTALL_MARKER_PARAM}=tok`, {
      getItem: blocked,
      removeItem: blocked,
    });
    const { capture } = create(win);

    capture.start();
    win.dispatchEvent(new Event('beforeinstallprompt', { cancelable: true }));

    expect(capture.requestedOnLoad()).toBe(false);
    expect(capture.promptEvent()).not.toBeNull();
    expect(win.history.replaceState).toHaveBeenCalledWith(null, '', '/treino/');
  });
});
