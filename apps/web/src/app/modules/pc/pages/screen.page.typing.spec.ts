import { type WritableSignal } from '@angular/core';
import { SENTINEL } from '../ui/live-keyboard';
import {
  TWO_MONITORS,
  flush,
  jpegFrame,
  restoreScreenStubs,
  setup,
  stubScreenImage,
} from './screen-page-test-kit';

describe('Tela do PC (página)', () => {
  beforeEach(() => {
    stubScreenImage();
  });
  afterEach(restoreScreenStubs);

  describe('typing and full screen', () => {
    async function live({ touch = true } = {}) {
      const kit = setup();
      kit.touchOn.set(touch);
      await kit.open(TWO_MONITORS);
      kit.peer.channel.receive(jpegFrame(1));
      await flush();
      kit.fixture.detectChanges();
      const keyboardButton = () => kit.root.querySelector<HTMLButtonElement>('button.keyboard');
      const fullscreenButton = () =>
        kit.root.querySelector<HTMLButtonElement>('button.fullscreen')!;
      const shell = () => kit.root.querySelector<HTMLElement>('.shell')!;
      const field = () => kit.root.querySelector<HTMLTextAreaElement>('textarea')!;
      const click = (button: HTMLButtonElement) => {
        button.click();
        kit.fixture.detectChanges();
      };
      return { ...kit, keyboardButton, fullscreenButton, shell, field, click };
    }

    /** O jsdom não tem a Fullscreen API: o teste a instala e a tira. */
    function installFullscreen({ refuse = false } = {}) {
      let element: Element | null = null;
      const grant = (target: Element) => {
        if (refuse) return Promise.reject(new Error('recusada'));
        element = target;
        document.dispatchEvent(new Event('fullscreenchange'));
        return Promise.resolve();
      };
      const request = vi.fn(function (this: Element) {
        return grant(this);
      });
      const exit = vi.fn(() => {
        element = null;
        document.dispatchEvent(new Event('fullscreenchange'));
        return Promise.resolve();
      });
      Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
        value: request,
        configurable: true,
      });
      Object.defineProperty(document, 'exitFullscreen', { value: exit, configurable: true });
      Object.defineProperty(document, 'fullscreenElement', {
        get: () => element,
        configurable: true,
      });
      /** O navegador saiu sozinho (Esc, voltar do Android). */
      const leaveBySystem = () => {
        element = null;
        document.dispatchEvent(new Event('fullscreenchange'));
      };
      return { request, exit, leaveBySystem };
    }

    /** Fullscreen API que só atende o pedido quando o teste manda, como um navegador que demora a conceder. */
    function installPendingFullscreen() {
      let element: Element | null = null;
      let waiting: (() => void) | null = null;
      const hold = (target: Element, resolve: () => void) => {
        waiting = () => {
          waiting = null;
          element = target;
          document.dispatchEvent(new Event('fullscreenchange'));
          resolve();
        };
      };
      const request = vi.fn(function (this: Element) {
        return new Promise<void>((resolve) => hold(this, resolve));
      });
      const exit = vi.fn(() => {
        element = null;
        document.dispatchEvent(new Event('fullscreenchange'));
        return Promise.resolve();
      });
      Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
        value: request,
        configurable: true,
      });
      Object.defineProperty(document, 'exitFullscreen', { value: exit, configurable: true });
      Object.defineProperty(document, 'fullscreenElement', {
        get: () => element,
        configurable: true,
      });
      /** O navegador concede o pedido que estava pendente. */
      const grant = () => waiting?.();
      return { request, exit, grant };
    }

    afterEach(() => {
      delete (HTMLElement.prototype as { requestFullscreen?: unknown }).requestFullscreen;
      delete (document as { exitFullscreen?: unknown }).exitFullscreen;
      delete (document as { fullscreenElement?: unknown }).fullscreenElement;
    });

    it('the keyboard button opens the phone keyboard and what is typed goes to the PC at once', async () => {
      const { keyboardButton, field, click, store } = await live();
      const button = keyboardButton()!;
      expect(button.textContent).toContain('Teclado');
      expect(button.getAttribute('aria-pressed')).toBe('false');
      click(button);
      expect(document.activeElement).toBe(field());
      expect(button.getAttribute('aria-pressed')).toBe('true');
      field().value = SENTINEL + 'olá';
      field().dispatchEvent(new Event('input', { bubbles: true }));
      expect(store.sendText.mock.calls).toEqual([['olá']]);
      // Tocar de novo fecha o teclado.
      click(button);
      expect(document.activeElement).not.toBe(field());
      expect(button.getAttribute('aria-pressed')).toBe('false');
    });

    it('keeps the typed text out of the page and out of storage', async () => {
      const { keyboardButton, field, click, root } = await live();
      click(keyboardButton()!);
      field().value = SENTINEL + 'segredo123';
      field().dispatchEvent(new Event('input', { bubbles: true }));
      await flush();
      expect(root.textContent).not.toContain('segredo123');
      const stored = [localStorage, sessionStorage].flatMap((area) =>
        Array.from({ length: area.length }, (_, index) => area.getItem(area.key(index)!) ?? ''),
      );
      expect(stored.some((value) => value.includes('segredo123'))).toBe(false);
    });

    describe('the place where the person types', () => {
      const FRAME = { top: 100, height: 600 };
      const IMAGE_HEIGHT = 900;

      /** Gives the frame and the enlarged image a box, and the PC cursor a place at `percent` of the image. */
      async function typingAt(percent: number) {
        const kit = await live();
        const { root, fixture, peer } = kit;
        const cursorY = Math.round((1080 * percent) / 100);
        peer.channel.receive(JSON.stringify({ k: 's.cur', x: 960, y: cursorY }));
        const host = root.querySelector('.shell')!.parentElement!;
        const lift = () => Number.parseFloat(host.style.getPropertyValue('--pc-image-lift')) || 0;
        let height = FRAME.height;
        root.querySelector('.frame')!.getBoundingClientRect = () =>
          ({ top: FRAME.top, bottom: FRAME.top + height, height }) as DOMRect;
        root.querySelector('canvas')!.getBoundingClientRect = () =>
          ({ top: FRAME.top - lift(), height: IMAGE_HEIGHT }) as DOMRect;
        const keyboard = (left: number) => {
          height = left;
          window.dispatchEvent(new Event('resize'));
        };
        const typing = (on: boolean) => {
          (fixture.componentInstance as unknown as { typing: WritableSignal<boolean> }).typing.set(
            on,
          );
          fixture.detectChanges();
        };
        const spot = () => FRAME.top - lift() + (IMAGE_HEIGHT * percent) / 100;
        return { ...kit, host, lift, keyboard, typing, spot };
      }

      it('rises above the keyboard, and the image goes back when it closes', async () => {
        const { typing, keyboard, lift, spot, host } = await typingAt(50);
        typing(true);
        expect(host.hasAttribute('data-typing')).toBe(true);
        keyboard(300);
        expect(spot()).toBeLessThan(FRAME.top + 300);
        expect(spot()).toBeGreaterThan(FRAME.top);
        const risen = lift();
        // Measured again with nothing new, it stays.
        keyboard(300);
        expect(lift()).toBe(risen);
        typing(false);
        expect(lift()).toBe(0);
        expect(host.hasAttribute('data-typing')).toBe(false);
      });

      it('leaves the image where it is when that place is in sight anyway', async () => {
        const { typing, keyboard, lift } = await typingAt(10);
        typing(true);
        keyboard(300);
        expect(lift()).toBe(0);
      });

      it('does not chase a place the person had moved out of sight', async () => {
        const { typing, keyboard, lift } = await typingAt(90);
        typing(true);
        keyboard(300);
        expect(lift()).toBe(0);
      });
    });

    it('typing follows the input access: no keyboard while the PC cannot take input', async () => {
      const { keyboardButton, field, store, fixture } = await live();
      store.phase.set('offline');
      fixture.detectChanges();
      expect(keyboardButton()!.disabled).toBe(true);
      expect(field().disabled).toBe(true);
    });

    it('offers the keyboard without the touch capability, since typing is the usual PC input', async () => {
      const { keyboardButton, root } = await live({ touch: false });
      expect(root.querySelector('.mouse')).toBeNull();
      expect(keyboardButton()).not.toBeNull();
    });

    it('enters and leaves full screen through the API, keeping the session, the monitor and the zoom', async () => {
      const api = installFullscreen();
      const { fullscreenButton, shell, click, root, createPeer, signaling, requests } =
        await live();
      // Escolhe o monitor que não é o principal.
      const monitorButtons = root.querySelectorAll<HTMLButtonElement>('.monitors button');
      click(monitorButtons[0]);
      expect(monitorButtons[0].getAttribute('aria-pressed')).toBe('true');
      const asked = requests().length;
      click(fullscreenButton());
      expect(api.request).toHaveBeenCalledOnce();
      expect(api.request.mock.contexts[0]).toBe(shell());
      expect(shell().classList).toContain('full');
      expect(shell().classList).not.toContain('pseudo');
      expect(fullscreenButton().textContent).toContain('Sair da Tela Cheia');
      expect(fullscreenButton().getAttribute('aria-pressed')).toBe('true');
      // A sessão segue a mesma: nenhuma oferta nova, nenhum fechamento, o monitor escolhido continua.
      expect(createPeer).toHaveBeenCalledOnce();
      expect(signaling.close).not.toHaveBeenCalled();
      expect(monitorButtons[0].getAttribute('aria-pressed')).toBe('true');
      expect(requests().length).toBe(asked);
      click(fullscreenButton());
      expect(api.exit).toHaveBeenCalledOnce();
      expect(shell().classList).not.toContain('full');
      expect(fullscreenButton().textContent).toContain('Tela Cheia');
      expect(monitorButtons[0].getAttribute('aria-pressed')).toBe('true');
      expect(createPeer).toHaveBeenCalledOnce();
    });

    it('follows the browser when it leaves full screen by itself', async () => {
      const api = installFullscreen();
      const { fullscreenButton, shell, click, fixture } = await live();
      click(fullscreenButton());
      api.leaveBySystem();
      fixture.detectChanges();
      expect(shell().classList).not.toContain('full');
      expect(fullscreenButton().getAttribute('aria-pressed')).toBe('false');
    });

    it('falls back to the CSS full screen without the API (iPhone) and leaves it with the button or Escape', async () => {
      const { fullscreenButton, shell, click, fixture, createPeer } = await live();
      click(fullscreenButton());
      expect(shell().classList).toContain('full');
      expect(shell().classList).toContain('pseudo');
      shell().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      fixture.detectChanges();
      expect(shell().classList).not.toContain('full');
      click(fullscreenButton());
      expect(shell().classList).toContain('pseudo');
      click(fullscreenButton());
      expect(shell().classList).not.toContain('full');
      expect(createPeer).toHaveBeenCalledOnce();
    });

    it('in full screen the failure of a key that did not reach the PC still shows', async () => {
      const { fullscreenButton, click, root, store, fixture } = await live();
      store.notice.set({ kind: 'network', message: 'Sem conexão com o PC.' });
      fixture.detectChanges();
      // Fora da tela cheia o aviso é da casca do módulo, não desta página.
      expect(root.querySelector('.fullscreen-notice')).toBeNull();
      click(fullscreenButton());
      expect(root.querySelector('.fullscreen-notice')?.textContent).toContain(
        'Sem conexão com o PC.',
      );
      expect(root.querySelector('.fullscreen-notice')?.getAttribute('role')).toBe('alert');
    });

    it('uses the CSS full screen when the browser says full screen is not allowed', async () => {
      installFullscreen();
      Object.defineProperty(document, 'fullscreenEnabled', { value: false, configurable: true });
      try {
        const { fullscreenButton, shell, click } = await live();
        click(fullscreenButton());
        expect(shell().classList).toContain('pseudo');
        expect(HTMLElement.prototype.requestFullscreen).not.toHaveBeenCalled();
      } finally {
        delete (document as { fullscreenEnabled?: unknown }).fullscreenEnabled;
      }
    });

    it('falls back to the CSS full screen when the browser refuses the API', async () => {
      installFullscreen({ refuse: true });
      const { fullscreenButton, shell, click, fixture } = await live();
      click(fullscreenButton());
      await flush();
      fixture.detectChanges();
      expect(shell().classList).toContain('pseudo');
    });

    it('leaves the CSS-covered full screen with Escape when the browser accepts the request and never enters', async () => {
      // Navegador que resolve o pedido sem entrar: o elemento nunca é o da tela cheia dele, e o Esc não vem do navegador.
      Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
        value: vi.fn(() => Promise.resolve()),
        configurable: true,
      });
      const { fullscreenButton, shell, click, fixture } = await live();
      click(fullscreenButton());
      await flush();
      fixture.detectChanges();
      expect(shell().classList).toContain('full');
      expect(shell().classList).not.toContain('pseudo');
      shell().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      fixture.detectChanges();
      expect(shell().classList).not.toContain('full');
      expect(fullscreenButton().textContent).toContain('Tela Cheia');
      expect(fullscreenButton().getAttribute('aria-pressed')).toBe('false');
    });

    it('exits a full screen the browser grants after the page already left it', async () => {
      const api = installPendingFullscreen();
      const { fullscreenButton, shell, click } = await live();
      click(fullscreenButton());
      expect(shell().classList).toContain('full');
      // Sai antes de o pedido ser atendido: ainda não há tela cheia nativa a desfazer.
      click(fullscreenButton());
      expect(shell().classList).not.toContain('full');
      expect(api.exit).not.toHaveBeenCalled();
      // O navegador concede tarde: a página, que marcou a saída, desfaz a tela cheia.
      api.grant();
      await flush();
      expect(api.exit).toHaveBeenCalledOnce();
      expect(document.fullscreenElement).toBeNull();
    });

    it('exits a full screen the browser grants after the page was left', async () => {
      const api = installPendingFullscreen();
      const { fullscreenButton, click, fixture } = await live();
      click(fullscreenButton());
      fixture.destroy();
      expect(api.exit).not.toHaveBeenCalled();
      // O pedido pendente se resolve depois de a página sair: a tela cheia concedida tarde é desfeita.
      api.grant();
      await flush();
      expect(api.exit).toHaveBeenCalledOnce();
      expect(document.fullscreenElement).toBeNull();
    });

    it('the zoom survives entering full screen', async () => {
      installFullscreen();
      const { fullscreenButton, click, root, fixture } = await live();
      const stage = root.querySelector<HTMLElement>('.stage')!;
      Object.defineProperty(stage, 'clientWidth', { value: 400, configurable: true });
      Object.defineProperty(stage, 'clientHeight', { value: 225, configurable: true });
      stage.getBoundingClientRect = () => ({ left: 0, top: 0 }) as DOMRect;
      stage.closest<HTMLElement>('.frame')!.setPointerCapture = () => undefined;
      const fire = (type: string, x: number, pointer: number) => {
        const event = new MouseEvent(type, { clientX: x, clientY: 100, bubbles: true });
        Object.defineProperty(event, 'pointerId', { value: pointer });
        stage.dispatchEvent(event);
      };
      fire('pointerdown', 150, 1);
      fire('pointerdown', 250, 2);
      fire('pointermove', 350, 2);
      fire('pointerup', 150, 1);
      fire('pointerup', 350, 2);
      fixture.detectChanges();
      const zoomed = root.querySelector<HTMLElement>('.view')!.style.transform;
      expect(zoomed).toContain('scale(');
      click(fullscreenButton());
      expect(root.querySelector<HTMLElement>('.view')!.style.transform).toBe(zoomed);
    });

    it('keeps the way out of full screen when the screen stops', async () => {
      const { fullscreenButton, shell, click, stop } = await live();
      click(fullscreenButton());
      stop();
      expect(shell().classList).toContain('full');
      click(fullscreenButton());
      expect(shell().classList).not.toContain('full');
    });

    it('leaving the page ends the API full screen', async () => {
      const api = installFullscreen();
      const { fullscreenButton, click, fixture } = await live();
      click(fullscreenButton());
      fixture.destroy();
      expect(api.exit).toHaveBeenCalledOnce();
      expect(document.fullscreenElement).toBeNull();
    });

    it('leaving the area on show ends the API full screen of the hidden screen layer', async () => {
      const api = installFullscreen();
      const { fullscreenButton, shell, click, fixture } = await live();
      click(fullscreenButton());
      expect(document.fullscreenElement).toBe(shell());
      fixture.componentRef.setInput('active', false);
      fixture.detectChanges();
      expect(api.exit).toHaveBeenCalledOnce();
      expect(document.fullscreenElement).toBeNull();
      expect(shell().classList).not.toContain('full');
    });

    it('leaving the area on show ends the CSS full screen, which does not come back on the next visit', async () => {
      Object.defineProperty(document, 'fullscreenEnabled', { value: false, configurable: true });
      try {
        const { fullscreenButton, shell, click, fixture } = await live();
        click(fullscreenButton());
        expect(shell().classList).toContain('pseudo');
        fixture.componentRef.setInput('active', false);
        fixture.detectChanges();
        fixture.componentRef.setInput('active', true);
        fixture.detectChanges();
        expect(shell().classList).not.toContain('full');
        expect(shell().classList).not.toContain('pseudo');
      } finally {
        delete (document as { fullscreenEnabled?: unknown }).fullscreenEnabled;
      }
    });

    it('leaving the page does not touch a full screen that belongs to someone else', async () => {
      const api = installFullscreen();
      const { fixture } = await live();
      await document.body.requestFullscreen();
      fixture.destroy();
      expect(api.exit).not.toHaveBeenCalled();
    });
  });
});
