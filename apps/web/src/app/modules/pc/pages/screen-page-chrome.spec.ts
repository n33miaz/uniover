import { type PcLiveKeyboard } from '../ui/live-keyboard';
import { ScreenPageChrome } from './screen-page-chrome';

interface FullscreenDoc {
  fullscreenElement?: Element | null;
  webkitFullscreenElement?: Element | null;
  fullscreenEnabled?: boolean;
  webkitFullscreenEnabled?: boolean;
  exitFullscreen?: () => unknown;
  webkitExitFullscreen?: () => unknown;
}

interface FullscreenShell {
  requestFullscreen?: () => void;
  webkitRequestFullscreen?: () => void;
}

function keyboardOf(active = false): PcLiveKeyboard {
  return {
    active,
    open: vi.fn(),
    close: vi.fn(),
    holdFocus: vi.fn(),
    restore: vi.fn(),
  } as unknown as PcLiveKeyboard;
}

/** A shell and document that expose only the fullscreen surface the page talks to. */
function setup({
  element = null,
  enabled = true,
  webkit = false,
  result = undefined,
  throws = false,
  withRequest = true,
  withShell = true,
  shell: given,
}: {
  element?: Element | null;
  enabled?: boolean;
  webkit?: boolean;
  result?: unknown;
  throws?: boolean;
  withRequest?: boolean;
  withShell?: boolean;
  shell?: HTMLElement | undefined;
} = {}) {
  const shell: HTMLElement | undefined = withShell
    ? (given ?? document.createElement('div'))
    : undefined;
  const request = vi.fn(() => {
    if (throws) throw new Error('refused');
    return result;
  }) as unknown as () => void;
  if (withRequest && shell) (shell as FullscreenShell).requestFullscreen = request;
  if (webkit && shell) (shell as FullscreenShell).webkitRequestFullscreen = request;
  const exit = vi.fn<() => void>(() => undefined);
  const doc: FullscreenDoc = {
    fullscreenElement: element,
    webkitFullscreenElement: webkit ? element : undefined,
    fullscreenEnabled: enabled,
    webkitFullscreenEnabled: webkit ? enabled : undefined,
    exitFullscreen: exit,
    webkitExitFullscreen: webkit ? exit : undefined,
  };
  const create = (keyboard?: PcLiveKeyboard) =>
    new ScreenPageChrome(
      doc as unknown as Document,
      () => shell,
      () => keyboard,
    );
  return { doc, shell, request, exit, create };
}

describe('ScreenPageChrome', () => {
  describe('keyboard', () => {
    it('opens a closed keyboard and closes an open one', () => {
      const first = keyboardOf();
      const second = keyboardOf(true);
      const { create } = setup();
      const chrome = create(first);
      chrome.toggleKeyboard();
      expect(first.open).toHaveBeenCalledOnce();
      expect(first.close).not.toHaveBeenCalled();
      const other = create(second);
      other.toggleKeyboard();
      expect(second.close).toHaveBeenCalledOnce();
      expect(second.open).not.toHaveBeenCalled();
    });

    it('does nothing without a keyboard', () => {
      const { create } = setup();
      const chrome = create();
      expect(() => {
        chrome.toggleKeyboard();
        chrome.holdKeyboard();
        chrome.keepKeyboard();
      }).not.toThrow();
    });

    it('holds the focus and restores it when the keyboard is there', () => {
      const keyboard = keyboardOf();
      const { create } = setup();
      const chrome = create(keyboard);
      chrome.holdKeyboard();
      chrome.keepKeyboard();
      expect(keyboard.holdFocus).toHaveBeenCalledOnce();
      expect(keyboard.restore).toHaveBeenCalledOnce();
    });
  });

  describe('toggleFullscreen', () => {
    it('stays off without a shell', () => {
      const { request, exit, create } = setup({ withShell: false });
      const chrome = create();
      chrome.toggleFullscreen();
      expect(chrome.fullscreen()).toBe('off');
      expect(request).not.toHaveBeenCalled();
      expect(exit).not.toHaveBeenCalled();
    });

    it('uses css when the shell cannot request fullscreen', () => {
      const { request, create } = setup({ withRequest: false });
      const chrome = create();
      chrome.toggleFullscreen();
      expect(chrome.fullscreen()).toBe('css');
      expect(request).not.toHaveBeenCalled();
    });

    it.each<[string, boolean, boolean]>([
      ['webkit', true, false],
      ['fullscreen', false, false],
    ])('uses css when the $s channel is disabled', (_name, webkit, enabled) => {
      const { create } = setup({ webkit, enabled });
      const chrome = create();
      chrome.toggleFullscreen();
      expect(chrome.fullscreen()).toBe('css');
    });

    it('enters api mode when the shell can request it', () => {
      const { request, create } = setup();
      const chrome = create();
      chrome.toggleFullscreen();
      expect(chrome.fullscreen()).toBe('api');
      expect(request).toHaveBeenCalledOnce();
    });

    it('falls back to css when the synchronous request throws', () => {
      const { create } = setup({ throws: true });
      const chrome = create();
      chrome.toggleFullscreen();
      expect(chrome.fullscreen()).toBe('css');
    });

    it('stays in api mode when the synchronous request succeeds', () => {
      const { exit, create } = setup();
      const chrome = create();
      chrome.toggleFullscreen();
      expect(chrome.fullscreen()).toBe('api');
      expect(exit).not.toHaveBeenCalled();
    });

    it('enters css when the promised request is rejected', async () => {
      const { create } = setup({ result: Promise.reject(new Error('denied')) });
      const chrome = create();
      chrome.toggleFullscreen();
      await Promise.resolve();
      expect(chrome.fullscreen()).toBe('css');
    });

    it('stays in api mode when the promised request resolves', async () => {
      const { create } = setup({ result: Promise.resolve() });
      const chrome = create();
      chrome.toggleFullscreen();
      await Promise.resolve();
      expect(chrome.fullscreen()).toBe('api');
    });

    it('toggling again leaves fullscreen', () => {
      const shell = document.createElement('div');
      const { exit, create } = setup({ shell, element: shell });
      const chrome = create();
      chrome.toggleFullscreen();
      expect(chrome.fullscreen()).toBe('api');
      chrome.toggleFullscreen();
      expect(chrome.fullscreen()).toBe('off');
      expect(exit).toHaveBeenCalledOnce();
    });
  });

  describe('leaveFullscreen', () => {
    it('from off switches nothing off and exits nothing', () => {
      const { exit, create } = setup();
      const chrome = create();
      chrome.leaveFullscreen();
      expect(chrome.fullscreen()).toBe('off');
      expect(exit).not.toHaveBeenCalled();
    });

    it('from css switches off without exiting', () => {
      const { exit, create } = setup({ withRequest: false });
      const chrome = create();
      chrome.toggleFullscreen();
      chrome.leaveFullscreen();
      expect(chrome.fullscreen()).toBe('off');
      expect(exit).not.toHaveBeenCalled();
    });

    it('from api with the shell as the element switches off and exits native', () => {
      const shell = document.createElement('div');
      const { exit, create } = setup({ shell, element: shell });
      const chrome = create();
      chrome.toggleFullscreen();
      chrome.leaveFullscreen();
      expect(chrome.fullscreen()).toBe('off');
      expect(exit).toHaveBeenCalledOnce();
    });

    it('from api with another element switches off without exiting', () => {
      const { exit, create } = setup();
      const chrome = create();
      chrome.toggleFullscreen();
      chrome.leaveFullscreen();
      expect(chrome.fullscreen()).toBe('off');
      expect(exit).not.toHaveBeenCalled();
    });
  });

  describe('exitFullscreenOverlay', () => {
    it('css switches off', () => {
      const { create } = setup({ withRequest: false });
      const chrome = create();
      chrome.toggleFullscreen();
      chrome.exitFullscreenOverlay();
      expect(chrome.fullscreen()).toBe('off');
    });

    it('api with a different element switches off', () => {
      const { create } = setup();
      const chrome = create();
      chrome.toggleFullscreen();
      chrome.exitFullscreenOverlay();
      expect(chrome.fullscreen()).toBe('off');
    });

    it('api with the shell as the element stays api', () => {
      const shell = document.createElement('div');
      const { create } = setup({ shell, element: shell });
      const chrome = create();
      chrome.toggleFullscreen();
      chrome.exitFullscreenOverlay();
      expect(chrome.fullscreen()).toBe('api');
    });

    it('off stays off', () => {
      const { create } = setup();
      const chrome = create();
      chrome.exitFullscreenOverlay();
      expect(chrome.fullscreen()).toBe('off');
    });
  });

  describe('syncFullscreenChange', () => {
    it('api without the shell as the element switches off', () => {
      const { create } = setup();
      const chrome = create();
      chrome.toggleFullscreen();
      chrome.syncFullscreenChange();
      expect(chrome.fullscreen()).toBe('off');
    });

    it('api with the shell as the element stays api', () => {
      const shell = document.createElement('div');
      const { create } = setup({ shell, element: shell });
      const chrome = create();
      chrome.toggleFullscreen();
      chrome.syncFullscreenChange();
      expect(chrome.fullscreen()).toBe('api');
    });

    it('css owning the element switches nothing and exits native', () => {
      const shell = document.createElement('div');
      const { exit, create } = setup({ withRequest: false, shell, element: shell });
      const chrome = create();
      chrome.toggleFullscreen();
      chrome.syncFullscreenChange();
      expect(chrome.fullscreen()).toBe('css');
      expect(exit).toHaveBeenCalledOnce();
    });

    it('off owning the element switches nothing and exits native', () => {
      const shell = document.createElement('div');
      const { exit, create } = setup({ shell, element: shell });
      const chrome = create();
      chrome.syncFullscreenChange();
      expect(chrome.fullscreen()).toBe('off');
      expect(exit).toHaveBeenCalledOnce();
    });

    it('not owning the element changes nothing and exits nothing', () => {
      const { exit, create } = setup({ withRequest: false });
      const chrome = create();
      chrome.toggleFullscreen();
      chrome.syncFullscreenChange();
      expect(chrome.fullscreen()).toBe('css');
      expect(exit).not.toHaveBeenCalled();
    });
  });

  describe('native exit', () => {
    it('without a native exit method does not throw', () => {
      const shell = document.createElement('div');
      const { doc, create } = setup({ shell, element: shell });
      delete doc.exitFullscreen;
      delete doc.webkitExitFullscreen;
      const chrome = create();
      chrome.toggleFullscreen();
      expect(() => chrome.leaveFullscreen()).not.toThrow();
      expect(chrome.fullscreen()).toBe('off');
    });

    it('a rejected native exit is swallowed', async () => {
      const shell = document.createElement('div');
      const { exit, create } = setup({ shell, element: shell });
      exit.mockImplementation(() => Promise.reject(new Error('gone')));
      const chrome = create();
      chrome.toggleFullscreen();
      chrome.leaveFullscreen();
      await Promise.resolve();
      expect(chrome.fullscreen()).toBe('off');
    });
  });
});
