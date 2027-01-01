import { HttpErrorResponse } from '@angular/common/http';
import { type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LONG_PRESS_MS } from '../input/pad-gesture';
import { PC_SWITCH_AWAY, PcSwitchAway } from '../input/switch-away';
import {
  FakeConnection,
  LAYOUT,
  MONITOR,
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

  describe('touch on the image', () => {
    /** Dá ao quadro o tamanho de 400 x 225 na tela (o jsdom não mede nada) e devolve o disparo de dedos. */
    function stageOf(root: HTMLElement) {
      const stage = root.querySelector<HTMLElement>('.stage')!;
      const size = (width: number, height: number) => {
        Object.defineProperty(stage, 'clientWidth', { value: width, configurable: true });
        Object.defineProperty(stage, 'clientHeight', { value: height, configurable: true });
      };
      size(400, 225);
      stage.getBoundingClientRect = () => ({ left: 10, top: 20 }) as DOMRect;
      // O jsdom recusa capturar um ponteiro que não está ativo; os dedos aqui são sintéticos.
      stage.closest<HTMLElement>('.frame')!.setPointerCapture = () => undefined;
      const fire = (type: string, x: number, y: number, pointer = 1) => {
        const event = new MouseEvent(type, { clientX: 10 + x, clientY: 20 + y, bubbles: true });
        Object.defineProperty(event, 'pointerId', { value: pointer });
        stage.dispatchEvent(event);
      };
      return { stage, fire, size };
    }

    async function touching() {
      const kit = setup();
      kit.touchOn.set(true);
      await kit.open();
      // O primeiro quadro desenhado é o que mostra a imagem (e a barra de toque).
      kit.peer.channel.receive(jpegFrame(1));
      await flush();
      kit.fixture.detectChanges();
      return { ...kit, ...stageOf(kit.root) };
    }

    beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));

    describe('the Mouse/Screen switch', () => {
      const backMs = () => TestBed.inject(PC_SWITCH_AWAY).backMs;
      const away = () => TestBed.inject(PcSwitchAway).away();
      const touchpad = (root: HTMLElement) =>
        root.querySelector<HTMLButtonElement>('.corner .mouse')!.click();

      it('never moves in direct touch, with one finger or two', async () => {
        const { fire, fixture } = await touching();
        expect(fixture.componentInstance.padOn()).toBe(false);
        fire('pointerdown', 200, 100);
        fire('pointermove', 260, 100);
        fire('pointerdown', 100, 100, 2);
        fire('pointermove', 260, 160);
        fire('pointermove', 100, 160, 2);
        expect(away()).toBe(false);
      });

      it('steps aside for a movement on the touchpad, and comes back after the wait', async () => {
        const { fire, fixture, root } = await touching();
        touchpad(root);
        expect(fixture.componentInstance.padOn()).toBe(true);
        fire('pointerdown', 200, 100);
        fire('pointermove', 203, 100);
        expect(away()).toBe(false);
        fire('pointermove', 240, 100);
        expect(away()).toBe(true);
        fire('pointerup', 240, 100);
        vi.advanceTimersByTime(backMs() - 1);
        expect(away()).toBe(true);
        vi.advanceTimersByTime(1);
        expect(away()).toBe(false);
      });

      it('comes back after the wait when the system takes the touch', async () => {
        const { fire, root } = await touching();
        touchpad(root);
        fire('pointerdown', 200, 100);
        fire('pointermove', 240, 100);
        fire('pointercancel', 240, 100);
        vi.advanceTimersByTime(backMs());
        expect(away()).toBe(false);
      });

      it('is needed over a sheet and in full screen, and not by the phone that types', async () => {
        const { fixture, root } = await touching();
        touchpad(root);
        const page = fixture.componentInstance as unknown as {
          needsSwitch(): boolean;
          typing: WritableSignal<boolean>;
          tipsOpen: WritableSignal<boolean>;
          fullscreen: WritableSignal<string>;
        };
        expect(page.needsSwitch()).toBe(false);
        page.typing.set(true);
        expect(page.needsSwitch()).toBe(false);
        page.typing.set(false);
        page.tipsOpen.set(true);
        expect(page.needsSwitch()).toBe(true);
        page.tipsOpen.set(false);
        page.fullscreen.set('css');
        expect(page.needsSwitch()).toBe(true);
        page.fullscreen.set('off');
        expect(page.needsSwitch()).toBe(false);
      });

      it('the touchpad gesture goes on, with no step lost or added, when the area changes under it', async () => {
        const { fire, fixture, root, stage, size, store } = await touching();
        touchpad(root);
        fire('pointerdown', 200, 100);
        fire('pointermove', 220, 100);
        // The area grows upwards and the image inside it moves and changes size: the finger is where it was.
        stage.getBoundingClientRect = () => ({ left: 10, top: -42 }) as DOMRect;
        size(200, 112);
        (
          fixture.componentInstance as unknown as { screenInput: { syncStage(): void } }
        ).screenInput.syncStage();
        fire('pointermove', 230, 105);
        const sum = store.movePointer.mock.calls.reduce(
          (all, [dx, dy]) => [all[0] + dx, all[1] + dy],
          [0, 0],
        );
        expect(sum).toEqual([30, 5]);
      });
    });

    it('shows the zoom value while the fingers pinch and hides it zoomBadgeMs after the last move', async () => {
      const { fire, fixture, root } = await touching();
      fixture.componentRef.setInput('zoomBadgeMs', 500);
      fixture.detectChanges();
      const badge = () => root.querySelector<HTMLElement>('.stage .zoom-badge');
      expect(badge()).toBeNull();
      // Opening the fingers from 100 to 200 px apart: 2x.
      fire('pointerdown', 300, 200, 1);
      fire('pointerdown', 400, 200, 2);
      fire('pointermove', 250, 200, 1);
      fire('pointermove', 200, 200, 1);
      fixture.detectChanges();
      expect(badge()?.textContent?.trim()).toMatch(/^2[.,]0x$/);
      expect(badge()?.getAttribute('aria-hidden')).toBe('true');
      fire('pointerup', 200, 200, 1);
      fire('pointerup', 400, 200, 2);
      vi.advanceTimersByTime(499);
      fixture.detectChanges();
      expect(badge()).not.toBeNull();
      vi.advanceTimersByTime(1);
      fixture.detectChanges();
      expect(badge()).toBeNull();
    });

    it('warm, a tap waits while the screen reconnects and works again with the new frame', async () => {
      const kit = setup();
      kit.touchOn.set(true);
      kit.fixture.componentRef.setInput('warm', true);
      kit.fixture.detectChanges();
      await flush();
      kit.peer.channel.receive(JSON.stringify(MONITOR));
      kit.peer.channel.receive(jpegFrame(1));
      await flush();
      kit.fixture.detectChanges();
      const next = new FakeConnection();
      kit.createPeer.mockReturnValueOnce(next);
      const { fire } = stageOf(kit.root);

      kit.peer.channel.dispatchEvent(new Event('close'));
      kit.fixture.detectChanges();
      fire('pointerdown', 200, 112.5);
      fire('pointerup', 200, 112.5);
      vi.advanceTimersByTime(400);
      expect(kit.direct.command).not.toHaveBeenCalledWith('pc.tap.v1', expect.anything());

      vi.advanceTimersByTime(1_000);
      await flush(60);
      next.channel.receive(JSON.stringify(MONITOR));
      next.channel.receive(jpegFrame(2));
      await flush();
      kit.fixture.detectChanges();
      fire('pointerdown', 200, 112.5);
      fire('pointerup', 200, 112.5);
      vi.advanceTimersByTime(400);
      expect(kit.direct.command).toHaveBeenCalledWith('pc.tap.v1', expect.anything());
    });

    it('a tap sends one tap at the point, relative to the monitor and with the size the app saw', async () => {
      const { fire, direct } = await touching();
      fire('pointerdown', 200, 112.5);
      fire('pointerup', 200, 112.5);
      expect(direct.command).not.toHaveBeenCalled();
      vi.advanceTimersByTime(400);
      expect(direct.command).toHaveBeenCalledOnce();
      expect(direct.command).toHaveBeenCalledWith('pc.tap.v1', {
        m: 7,
        l: LAYOUT,
        u: 32768,
        v: 32768,
        w: 1920,
        h: 1080,
        button: 'LEFT',
        action: 'CLICK',
      });
    });

    it('a tap still waiting for its double-tap window is dropped when the screen leaves the area on show', async () => {
      const { fire, direct, fixture } = await touching();
      fire('pointerdown', 200, 112.5);
      fire('pointerup', 200, 112.5);
      fixture.componentRef.setInput('active', false);
      fixture.detectChanges();
      vi.advanceTimersByTime(400);
      expect(direct.command).not.toHaveBeenCalled();
    });

    it('has only the mouse key over the image, with one monitor too, and nothing above it', async () => {
      const { root } = await touching();
      expect(root.querySelector('.tools')).toBeNull();
      expect(root.textContent).not.toMatch(/Toque direto|Rolar|Zoom 1x/);
      const keys = [...root.querySelectorAll<HTMLButtonElement>('.frame button')];
      expect(keys.map((key) => key.getAttribute('aria-label'))).toEqual(['Touchpad']);
      expect(root.querySelector('.monitors')).toBeNull();
    });

    it('the mouse key turns the touchpad on, tints the whole frame and turns it off again', async () => {
      const { fixture, root } = await touching();
      const key = mouseKey(root);
      const frame = root.querySelector('.frame')!;
      expect(key.getAttribute('aria-pressed')).toBe('false');
      expect(frame.classList).not.toContain('touchpad');
      key.click();
      fixture.detectChanges();
      expect(key.getAttribute('aria-pressed')).toBe('true');
      expect(frame.classList).toContain('touchpad');
      key.click();
      fixture.detectChanges();
      expect(key.getAttribute('aria-pressed')).toBe('false');
      expect(frame.classList).not.toContain('touchpad');
    });

    it('does nothing when the PC does not declare the touch (the screen is only for viewing)', async () => {
      const kit = setup();
      await kit.open();
      kit.peer.channel.receive(jpegFrame(1));
      await flush();
      kit.fixture.detectChanges();
      const { fire } = stageOf(kit.root);
      fire('pointerdown', 20, 20);
      fire('pointerup', 20, 20);
      vi.advanceTimersByTime(400);
      expect(kit.direct.command).not.toHaveBeenCalled();
      expect(kit.root.querySelector('.mouse')).toBeNull();
    });

    it('does not send the tap to an agent whose channel did not list it', async () => {
      const { fire, direct, fixture, root } = await touching();
      direct.accepts.mockReturnValue(false);
      fire('pointerdown', 20, 20);
      fire('pointerup', 20, 20);
      vi.advanceTimersByTime(400);
      fixture.detectChanges();
      expect(direct.command).not.toHaveBeenCalled();
      expect(root.querySelector('.notice')?.textContent).toContain('canal direto');
    });

    it('a changed monitor layout is told to the person, who waits for the new image', async () => {
      const { fire, direct, fixture, root } = await touching();
      direct.command.mockRejectedValueOnce(
        new HttpErrorResponse({ status: 502, error: { agentError: 'stale_layout' } }),
      );
      fire('pointerdown', 20, 20);
      fire('pointerup', 20, 20);
      vi.advanceTimersByTime(400);
      await flush();
      fixture.detectChanges();
      expect(root.querySelector('.notice')?.textContent).toContain('monitores do PC mudaram');
    });

    it('an administrator window says why the click did not happen', async () => {
      const { fire, direct, fixture, root } = await touching();
      direct.command.mockRejectedValueOnce(
        new HttpErrorResponse({ status: 502, error: { agentError: 'elevated_window' } }),
      );
      fire('pointerdown', 20, 20);
      fire('pointerup', 20, 20);
      vi.advanceTimersByTime(400);
      await flush();
      fixture.detectChanges();
      expect(root.querySelector('.notice')?.textContent).toContain('janela de administrador');
    });

    it('a drag sends DOWN, absolute positions and UP, and the UP goes even if the page closes in the middle', async () => {
      const { fire, direct, fixture } = await touching();
      fire('pointerdown', 100, 100);
      fire('pointerup', 100, 100);
      vi.advanceTimersByTime(50);
      fire('pointerdown', 100, 100);
      vi.advanceTimersByTime(250);
      fire('pointermove', 200, 150);
      expect(direct.command).toHaveBeenCalledWith(
        'pc.tap.v1',
        expect.objectContaining({ action: 'DOWN', button: 'LEFT' }),
      );
      expect(direct.sendAbsolute).toHaveBeenLastCalledWith({
        m: 7,
        l: LAYOUT,
        u: 32768,
        v: 43690,
        w: 1920,
        h: 1080,
      });
      fixture.destroy();
      expect(direct.command).toHaveBeenLastCalledWith(
        'pc.tap.v1',
        expect.objectContaining({ action: 'UP', button: 'LEFT' }),
      );
    });

    it('a layout change drops the tap that was waiting for its second touch', async () => {
      const { fire, direct, peer } = await touching();
      fire('pointerdown', 100, 100);
      fire('pointerup', 100, 100);
      peer.channel.receive(
        JSON.stringify({
          k: 's.mon',
          monitors: [{ id: 7, width: 800, height: 600, primary: true }],
        }),
      );
      vi.advanceTimersByTime(1000);
      expect(direct.command).not.toHaveBeenCalled();
    });

    it('after switching monitor the old image takes no tap, not even when a late frame of the old monitor arrives', async () => {
      const kit = setup();
      kit.touchOn.set(true);
      kit.action().click();
      await flush();
      kit.peer.channel.receive(JSON.stringify(TWO_MONITORS));
      kit.fixture.detectChanges();
      kit.peer.channel.receive(jpegFrame(1));
      await flush();
      kit.fixture.detectChanges();
      const { fire } = stageOf(kit.root);
      // O pedido seguinte (do monitor 7) sai e fica em andamento.
      vi.advanceTimersByTime(200);
      expect(kit.requests().at(-1)?.['monitor']).toBe(7);
      kit.root.querySelectorAll<HTMLButtonElement>('.monitors button')[0].click();
      kit.fixture.detectChanges();
      const tap = () => {
        fire('pointerdown', 200, 112.5);
        fire('pointerup', 200, 112.5);
        vi.advanceTimersByTime(400);
      };
      // A imagem na tela ainda é a do monitor 7: o toque nela não sai.
      tap();
      expect(kit.direct.command).not.toHaveBeenCalled();
      // Chega o quadro do pedido antigo (monitor 7): continua sem toque.
      kit.peer.channel.receive(jpegFrame(2));
      await flush();
      tap();
      expect(kit.direct.command).not.toHaveBeenCalled();
      // O pedido do monitor 3 sai e o quadro dele é pintado: agora o toque vai, com o monitor e o tamanho dele.
      vi.advanceTimersByTime(0);
      expect(kit.requests().at(-1)?.['monitor']).toBe(3);
      kit.peer.channel.receive(jpegFrame(3));
      await flush();
      tap();
      expect(kit.direct.command).toHaveBeenCalledExactlyOnceWith('pc.tap.v1', {
        m: 3,
        l: 0x0bad_cafe,
        u: 32768,
        v: 32768,
        w: 1280,
        h: 1024,
        button: 'LEFT',
        action: 'CLICK',
      });
    });

    it('a new arrangement with the same monitor number and size takes no tap until its own frame is drawn', async () => {
      const { fire, direct, peer } = await touching();
      // Dois monitores iguais, o primeiro desligado: o mesmo número e tamanho, outra impressão.
      peer.channel.receive(JSON.stringify({ ...MONITOR, layout: LAYOUT + 1 }));
      fire('pointerdown', 200, 112.5);
      fire('pointerup', 200, 112.5);
      vi.advanceTimersByTime(400);
      expect(direct.command).not.toHaveBeenCalled();
      peer.channel.receive(jpegFrame(2));
      await flush();
      vi.advanceTimersByTime(0);
      peer.channel.receive(jpegFrame(3));
      await flush();
      fire('pointerdown', 200, 112.5);
      fire('pointerup', 200, 112.5);
      vi.advanceTimersByTime(400);
      expect(direct.command).toHaveBeenCalledWith(
        'pc.tap.v1',
        expect.objectContaining({ m: 7, l: LAYOUT + 1 }),
      );
    });

    it('an older PC without the layout print never gets a tap on the image', async () => {
      const kit = setup();
      kit.touchOn.set(true);
      kit.action().click();
      await flush();
      kit.peer.channel.receive(JSON.stringify({ k: 's.mon', monitors: MONITOR.monitors }));
      kit.fixture.detectChanges();
      kit.peer.channel.receive(jpegFrame(1));
      await flush();
      kit.fixture.detectChanges();
      const { fire } = stageOf(kit.root);
      fire('pointerdown', 200, 112.5);
      fire('pointerup', 200, 112.5);
      vi.advanceTimersByTime(400);
      expect(kit.direct.command).not.toHaveBeenCalled();
    });

    it('a stage resize applies the clamped zoom at once, and the touch after it maps with the transform on screen', async () => {
      let resized: (() => void) | undefined;
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(callback: () => void) {
            resized = callback;
          }
          readonly observe = vi.fn();
          readonly disconnect = vi.fn();
        },
      );
      const { fire, direct, fixture, root, size } = await touching();
      const view = () => root.querySelector<HTMLElement>('.view')!.style.transform;
      // Pinça abrindo perto do canto de baixo à direita: 2x, e a imagem desliza até o limite (-400, -225).
      fire('pointerdown', 300, 200, 1);
      fire('pointerdown', 400, 200, 2);
      fire('pointermove', 200, 200, 1);
      fire('pointerup', 200, 200, 1);
      fire('pointerup', 400, 200, 2);
      fixture.detectChanges();
      const before = view();
      expect(before).toContain('scale(');
      // O palco encolhe (o aparelho girou): o observador ajusta o deslocamento e a imagem na tela muda já.
      size(200, 112.5);
      resized?.();
      fixture.detectChanges();
      expect(view()).not.toBe(before);
      // O toque seguinte usa a transformação que está na tela.
      vi.advanceTimersByTime(1000);
      direct.command.mockClear();
      fire('pointerdown', 100, 56.25);
      fire('pointerup', 100, 56.25);
      vi.advanceTimersByTime(400);
      expect(direct.command).toHaveBeenCalledOnce();
      const sent = direct.command.mock.calls[0][1] as { u: number; v: number };
      // O que a pessoa vê sob o dedo: o ponto da imagem pela transformação aplicada ao elemento.
      const match = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/.exec(view())!;
      const [panX, panY, scale] = match.slice(1).map(Number);
      expect(sent.u).toBe(Math.round(Math.min(1, Math.max(0, (100 - panX) / scale / 200)) * 65535));
      expect(sent.v).toBe(
        Math.round(Math.min(1, Math.max(0, (56.25 - panY) / scale / 112.5)) * 65535),
      );
    });

    it('in touchpad mode the finger moves the pointer by steps and never sends a tap on the image', async () => {
      const { fire, direct, store, fixture, root } = await touching();
      mouseKey(root).click();
      fixture.detectChanges();
      fire('pointerdown', 100, 100);
      fire('pointermove', 140, 100);
      fire('pointerup', 140, 100);
      expect(store.movePointer).toHaveBeenCalled();
      expect(store.beginGesture).toHaveBeenCalledOnce();
      expect(store.endGesture).toHaveBeenCalledOnce();
      expect(direct.command).not.toHaveBeenCalled();
      expect(direct.sendAbsolute).not.toHaveBeenCalled();
    });

    for (const end of ['pointerup', 'pointercancel']) {
      it(`a drag in touchpad mode releases with retries on ${end}`, async () => {
        const { fire, store, fixture, root } = await touching();
        mouseKey(root).click();
        fixture.detectChanges();
        fire('pointerdown', 100, 100);
        vi.advanceTimersByTime(LONG_PRESS_MS);
        expect(store.startDrag).toHaveBeenCalledOnce();
        fire(end, 100, 100);
        expect(store.release).toHaveBeenCalledExactlyOnceWith({ persistent: true });
      });
    }

    /** A frame of 400 x 600 around the image of 400 x 225: the rest is the empty part. */
    function tallFrame(root: HTMLElement): HTMLElement {
      const frame = root.querySelector<HTMLElement>('.frame')!;
      Object.defineProperty(frame, 'clientWidth', { value: 400, configurable: true });
      Object.defineProperty(frame, 'clientHeight', { value: 600, configurable: true });
      return frame;
    }
    const mouseKey = (root: HTMLElement) =>
      root.querySelector<HTMLButtonElement>('.corner .mouse')!;

    for (const mode of ['direct', 'pad'] as const) {
      const what =
        mode === 'direct'
          ? 'moves the image and sends nothing to the PC'
          : 'moves the pointer and leaves the image in its place';
      it(`a finger on the empty part ${what} (${mode})`, async () => {
        const { fire, direct, store, fixture, root } = await touching();
        const frame = tallFrame(root);
        expect(frame.classList).toContain('live');
        const view = root.querySelector<HTMLElement>('.view')!;
        if (mode === 'pad') {
          mouseKey(root).click();
          fire('pointerdown', 200, 300);
          fire('pointermove', 240, 450);
          fire('pointerup', 240, 450);
          vi.advanceTimersByTime(1000);
          fixture.detectChanges();
          expect(store.beginGesture).toHaveBeenCalledOnce();
          expect(store.movePointer).toHaveBeenCalled();
          expect(store.endGesture).toHaveBeenCalledOnce();
          expect(store.click).not.toHaveBeenCalled();

          // A tap there is a click, as on the image.
          fire('pointerdown', 200, 500);
          fire('pointerup', 200, 500);
          vi.advanceTimersByTime(1000);
          fixture.detectChanges();
          expect(store.click).toHaveBeenCalledExactlyOnceWith('LEFT');
          expect(view.style.transform).toBe('');
          expect(direct.command).not.toHaveBeenCalled();
          expect(direct.sendAbsolute).not.toHaveBeenCalled();
          return;
        }
        fire('pointerdown', 200, 300);
        fire('pointerup', 200, 300);
        vi.advanceTimersByTime(1000);
        fire('pointerdown', 200, 300);
        fire('pointermove', 240, 450);
        fire('pointerup', 240, 450);
        vi.advanceTimersByTime(1000);
        fixture.detectChanges();
        expect(view.style.transform).toBe('translate(40px, 150px) scale(1)');
        expect(direct.command).not.toHaveBeenCalled();
        expect(direct.sendAbsolute).not.toHaveBeenCalled();
        expect(store.movePointer).not.toHaveBeenCalled();
        expect(store.beginGesture).not.toHaveBeenCalled();
        expect(store.click).not.toHaveBeenCalled();

        // Two taps on the part that is empty now bring the image back, and the PC gets nothing of it either.
        for (let tap = 0; tap < 2; tap++) {
          fire('pointerdown', 200, 500);
          fire('pointerup', 200, 500);
        }
        vi.advanceTimersByTime(1000);
        fixture.detectChanges();
        expect(view.style.transform).toBe('');
        expect(direct.command).not.toHaveBeenCalled();
        expect(store.click).not.toHaveBeenCalled();
      });
    }

    it('a tap on the moved image sends the pixel under the finger', async () => {
      const { fire, direct, root } = await touching();
      tallFrame(root);
      fire('pointerdown', 200, 300);
      fire('pointermove', 240, 450);
      fire('pointerup', 240, 450);
      fire('pointerdown', 40 + 100, 150 + 112.5);
      fire('pointerup', 40 + 100, 150 + 112.5);
      vi.advanceTimersByTime(400);
      expect(direct.command).toHaveBeenCalledOnce();
      expect(direct.command.mock.calls[0][1]).toMatchObject({
        u: 16384,
        v: 32768,
        action: 'CLICK',
      });
    });

    /** Opens two fingers on the image from 100 to 200 px apart: 2x. */
    function zoomIn(fire: ReturnType<typeof stageOf>['fire']): void {
      fire('pointerdown', 100, 100, 1);
      fire('pointerdown', 200, 100, 2);
      fire('pointermove', 250, 100, 2);
      fire('pointermove', 300, 100, 2);
      fire('pointerup', 100, 100, 1);
      fire('pointerup', 300, 100, 2);
    }

    it('a double tap on the zoomed image brings it back, and at rest it is a double click on the PC', async () => {
      const { fire, direct, fixture, root } = await touching();
      const view = () => root.querySelector<HTMLElement>('.view')!.style.transform;
      const doubleTap = () => {
        for (let tap = 0; tap < 2; tap++) {
          fire('pointerdown', 200, 100);
          fire('pointerup', 200, 100);
        }
        vi.advanceTimersByTime(1000);
        fixture.detectChanges();
      };
      zoomIn(fire);
      fixture.detectChanges();
      expect(view()).toContain('scale(2)');
      doubleTap();
      expect(view()).toBe('');
      expect(direct.command).not.toHaveBeenCalled();
      doubleTap();
      expect(direct.command).toHaveBeenCalledExactlyOnceWith(
        'pc.tap.v1',
        expect.objectContaining({ button: 'LEFT', action: 'DOUBLE' }),
      );
    });

    it('pinching back to the normal size puts the image where it rests', async () => {
      const { fire, direct, fixture, root } = await touching();
      const view = () => root.querySelector<HTMLElement>('.view')!.style.transform;
      zoomIn(fire);
      fixture.detectChanges();
      expect(view()).toContain('scale(2)');
      fire('pointerdown', 50, 100, 1);
      fire('pointerdown', 350, 100, 2);
      fire('pointermove', 200, 160, 1);
      fire('pointermove', 260, 160, 2);
      fire('pointerup', 200, 160, 1);
      fire('pointerup', 260, 160, 2);
      vi.advanceTimersByTime(1000);
      fixture.detectChanges();
      expect(view()).toBe('');
      expect(direct.command).not.toHaveBeenCalled();
    });

    it('a two-finger tap sends one right click at the point between the fingers', async () => {
      const { fire, direct } = await touching();
      fire('pointerdown', 150, 112.5, 1);
      fire('pointerdown', 250, 112.5, 2);
      fire('pointerup', 150, 112.5, 1);
      fire('pointerup', 250, 112.5, 2);
      vi.advanceTimersByTime(1000);
      expect(direct.command).toHaveBeenCalledExactlyOnceWith(
        'pc.tap.v1',
        expect.objectContaining({ u: 32768, v: 32768, button: 'RIGHT', action: 'CLICK' }),
      );
    });

    it('two fingers moving together scroll the PC without zooming the image', async () => {
      const { fire, direct, store, fixture, root } = await touching();
      fire('pointerdown', 100, 100, 1);
      fire('pointerdown', 200, 100, 2);
      fire('pointermove', 100, 140, 1);
      fire('pointermove', 200, 140, 2);
      fire('pointerup', 100, 140, 1);
      fire('pointerup', 200, 140, 2);
      vi.advanceTimersByTime(1000);
      fixture.detectChanges();
      expect(store.scrollPointer).toHaveBeenCalled();
      expect(root.querySelector<HTMLElement>('.view')!.style.transform).toBe('');
      expect(direct.command).not.toHaveBeenCalled();
    });

    it('zooming and panning with two fingers never click nor move the PC pointer, not even a tap still waiting', async () => {
      const { fire, direct, store, fixture, root } = await touching();
      // Um toque que ainda espera o segundo e, logo depois, a pinça: o toque que esperava é descartado.
      fire('pointerdown', 100, 100, 1);
      fire('pointerup', 100, 100, 1);
      vi.advanceTimersByTime(50);
      fire('pointerdown', 100, 100, 1);
      fire('pointerdown', 200, 100, 2);
      fire('pointermove', 300, 100, 2);
      // Os dois dedos andam juntos: só desloca a imagem ampliada.
      fire('pointermove', 80, 60, 1);
      fire('pointermove', 280, 60, 2);
      fire('pointerup', 80, 60, 1);
      fire('pointerup', 280, 60, 2);
      vi.advanceTimersByTime(1000);
      fixture.detectChanges();
      expect(root.querySelector<HTMLElement>('.view')!.style.transform).toContain('scale(');
      expect(direct.command).not.toHaveBeenCalled();
      expect(direct.sendAbsolute).not.toHaveBeenCalled();
      expect(store.click).not.toHaveBeenCalled();
      expect(store.movePointer).not.toHaveBeenCalled();
    });
  });
});
