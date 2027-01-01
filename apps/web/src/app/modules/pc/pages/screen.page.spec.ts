import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { DirectScreenSign } from '../../../core/direct/direct-screen-sign';
import { safeCode } from '../../../core/telemetry/telemetry-sanitize';
import { PcInput } from '../data/pc-input';
import { LOCKED_RETRY_DELAYS_MS } from '../data/screen-connection-state';
import { PcScreenProbeLease } from '../data/screen-probe-lease';
import { SENTINEL } from '../ui/live-keyboard';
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

/** Past the time the page used to stop trying at. */
const LONG_MS = 10 * 60_000;

describe('Tela do PC (página)', () => {
  let drawImage: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    drawImage = stubScreenImage();
  });
  afterEach(restoreScreenStubs);

  describe('the time of the last image, for the direct channel', () => {
    async function heard() {
      vi.useFakeTimers();
      const harness = setup();
      await harness.open();
      const lastHeard = () => TestBed.inject(DirectScreenSign).lastHeard('sessao-pc');
      expect(lastHeard()).toBe(Date.now());
      return { ...harness, lastHeard };
    }

    it('is forgotten when the view closes', async () => {
      const { stop, lastHeard } = await heard();
      stop();
      expect(lastHeard()).toBe(0);
    });

    it('is forgotten when the page goes away', async () => {
      const { fixture, lastHeard } = await heard();
      fixture.destroy();
      expect(lastHeard()).toBe(0);
    });

    it('is forgotten when the owner stops the view on the PC', async () => {
      const { peer, lastHeard } = await heard();
      peer.channel.receive(JSON.stringify({ k: 's.state', state: 'stopped' }));
      expect(lastHeard()).toBe(0);
    });

    it('stays when the screen drops by itself', async () => {
      const { peer, lastHeard } = await heard();
      peer.channel.dispatchEvent(new Event('close'));
      expect(peer.close).toHaveBeenCalledOnce();
      expect(lastHeard()).toBe(Date.now());
    });
  });

  it('warm, steps aside while the latency probe holds the screen and opens again after it', async () => {
    const harness = setup();
    harness.fixture.componentRef.setInput('warm', true);
    harness.fixture.detectChanges();
    await flush();
    expect(harness.createPeer).toHaveBeenCalledTimes(1);

    const lease = TestBed.inject(PcScreenProbeLease);
    lease.begin();
    harness.fixture.detectChanges();
    await flush();
    expect(harness.signaling.close).toHaveBeenCalledWith('sessao-tela', true);
    expect(harness.createPeer).toHaveBeenCalledTimes(1);

    lease.end();
    harness.fixture.detectChanges();
    await flush();
    expect(harness.createPeer).toHaveBeenCalledTimes(2);
  });

  it('warm, does not open a new session while the page is being left, and opens again if it comes back', async () => {
    const harness = setup();
    harness.fixture.componentRef.setInput('warm', true);
    harness.fixture.detectChanges();
    await flush();
    expect(harness.createPeer).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event('pagehide'));
    harness.fixture.detectChanges();
    await flush();
    expect(harness.signaling.close).toHaveBeenCalled();
    expect(harness.createPeer).toHaveBeenCalledTimes(1);

    // Restored from the back-forward cache: the warm screen is wanted again.
    window.dispatchEvent(new Event('pageshow'));
    harness.fixture.detectChanges();
    await flush();
    expect(harness.createPeer).toHaveBeenCalledTimes(2);
  });

  it('opens the screen channel, authenticates and asks for the first frame as soon as the monitor size arrives', async () => {
    const { peer, signaling, requests, open } = setup();
    await open();

    expect(peer.createDataChannel).toHaveBeenCalledWith('screen', { ordered: true });
    expect(signaling.offer).toHaveBeenCalledWith('OFERTA', {
      scopes: ['screen'],
      tvId: null,
      parentSessionId: 'sessao-pc',
    });
    expect(peer.channel.send).toHaveBeenCalledWith(
      JSON.stringify({ k: 'auth', token: 'autorizacao-tela' }),
    );
    expect(requests()).toEqual([
      { k: 's.get', monitor: 7, width: 1280, fps: 6, marker: 0, reset: true },
    ]);
  });

  it('pulls the next frame only after drawing the previous one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { peer, requests, open } = setup();
    await open();
    vi.advanceTimersByTime(2_000);
    expect(requests()).toHaveLength(1);

    peer.channel.receive(jpegFrame(1));
    await flush();
    vi.advanceTimersByTime(250);
    expect(requests()).toHaveLength(2);
    expect(requests()[1]['reset']).toBe(false);
  });

  describe('asks for images faster right after a touch or key', () => {
    /** The first image is on show and the next request waits for its time. */
    async function waiting() {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      const harness = setup();
      harness.touchOn.set(true);
      await harness.open();
      harness.peer.channel.receive(jpegFrame(1));
      await flush();
      harness.fixture.detectChanges();
      vi.advanceTimersByTime(110);
      expect(harness.requests()).toHaveLength(1);
      const asked = () => {
        vi.advanceTimersByTime(0);
        return harness.requests().slice(1);
      };
      return { ...harness, asked };
    }

    it('after a touch on the image', async () => {
      const { fixture, root, store, asked } = await waiting();
      fixture.componentInstance['toggleMode']();
      const frame = root.querySelector<HTMLElement>('.frame')!;
      frame.setPointerCapture = vi.fn();
      frame.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
      frame.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
      expect(store.click).toHaveBeenCalledOnce();
      expect(asked()).toEqual([expect.objectContaining({ fps: 10, reset: false })]);
    });

    it('after text typed on the phone, before the PC answers', async () => {
      const { root, store, asked } = await waiting();
      store.sendText.mockReturnValue(new Promise(() => undefined));
      const field = root.querySelector<HTMLTextAreaElement>('textarea.field')!;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      expect(asked()).toHaveLength(0);
      field.value = SENTINEL + 'a';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      expect(store.sendText).toHaveBeenCalledOnce();
      expect(asked()).toEqual([expect.objectContaining({ fps: 10 })]);
    });

    it('after a key from any part of the app, until the page goes away', async () => {
      const { fixture, asked } = await waiting();
      TestBed.inject(PcInput).sendKey('ENTER');
      await flush();
      expect(asked()).toEqual([expect.objectContaining({ fps: 10 })]);
      fixture.destroy();
      TestBed.inject(PcInput).sendKey('ENTER');
      await flush();
      expect(asked()).toHaveLength(1);
    });

    it('not while another area is on show', async () => {
      const { fixture, asked } = await waiting();
      fixture.componentRef.setInput('active', false);
      TestBed.inject(PcInput).sendKey('ENTER');
      await flush();
      expect(asked()).toHaveLength(0);
    });

    it('not while the page is hidden', async () => {
      const { asked } = await waiting();
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      TestBed.inject(PcInput).sendKey('ENTER');
      await flush();
      expect(asked()).toHaveLength(0);
    });
  });

  it('does not ask again while the frame is still being decoded, and asks after drawing it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let decoded!: (bitmap: { width: number; height: number; close: () => void }) => void;
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(
        () =>
          new Promise((resolve) => {
            decoded = resolve;
          }),
      ),
    );
    const { peer, requests, open } = setup();
    await open();

    peer.channel.receive(jpegFrame(1));
    await flush();
    vi.advanceTimersByTime(5_000);
    expect(requests()).toHaveLength(1);
    expect(drawImage).not.toHaveBeenCalled();

    decoded({ width: 640, height: 360, close: vi.fn() });
    await flush();
    expect(drawImage).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(250);
    expect(requests()).toHaveLength(2);
  });

  it.each([
    { width: 1080, height: 1920, frameWidth: 1080, frameHeight: 1920 },
    { width: 1920, height: 1200, frameWidth: 1280, frameHeight: 800 },
    { width: 320, height: 600, frameWidth: 320, frameHeight: 600 },
  ])(
    'draws the pending frame after the monitor changes to $width × $height',
    async ({ width, height, frameWidth, frameHeight }) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const bitmap = { width: frameWidth, height: frameHeight, close: vi.fn() };
      vi.mocked(createImageBitmap).mockResolvedValue(bitmap as ImageBitmap);
      const { peer, requests, open } = setup();
      await open();
      peer.channel.receive(
        JSON.stringify({
          ...MONITOR,
          layout: LAYOUT + 1,
          monitors: [{ ...MONITOR.monitors[0], width, height }],
        }),
      );
      vi.advanceTimersByTime(2_000);
      expect(requests().map((r) => r['width'])).toEqual([1280]);

      peer.channel.receive(jpegFrame(1, { width: frameWidth, height: frameHeight }));
      await flush();

      expect(createImageBitmap).toHaveBeenCalledTimes(1);
      expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0);
      expect(peer.close).not.toHaveBeenCalled();
      vi.advanceTimersByTime(0);
      expect(requests().map((r) => r['width'])).toEqual([1280, frameWidth]);
    },
  );

  it.each([
    { width: 641, height: 400 },
    { width: 640, height: 401 },
  ])('rejects a pending frame of $width × $height after a monitor resize', async (size) => {
    const { fixture, peer, requests, open } = setup();
    await open({ ...MONITOR, monitors: [{ ...MONITOR.monitors[0], width: 640, height: 360 }] });
    peer.channel.receive(
      JSON.stringify({
        ...MONITOR,
        layout: LAYOUT + 1,
        monitors: [{ ...MONITOR.monitors[0], height: 1200 }],
      }),
    );
    expect(requests().map((r) => r['width'])).toEqual([640]);

    peer.channel.receive(jpegFrame(1, size));
    await flush();
    fixture.detectChanges();

    expect(createImageBitmap).not.toHaveBeenCalled();
    expect(fixture.componentInstance['phase']()).toBe('failed');
  });

  it('ends the session when a frame arrives while the previous one is still being decoded', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => new Promise(() => undefined)),
    );
    const { peer, open } = setup();
    await open();
    peer.channel.receive(jpegFrame(1));
    await flush();
    peer.channel.receive(jpegFrame(2));
    expect(peer.close).toHaveBeenCalled();
  });

  it('shows the locked notice without touching the pending request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, peer, root, requests, open } = setup();
    await open();

    peer.channel.receive('{"k":"s.state","state":"locked"}');
    fixture.detectChanges();
    // No notice for the lock: the loading light stays until the first frame.
    expect(root.querySelector('.notice')).toBeNull();
    expect(root.querySelector('.loading')).not.toBeNull();
    // O estado não responde ao pedido: nenhum segundo `s.get` sai com o primeiro ainda em andamento.
    vi.advanceTimersByTime(1_100);
    expect(requests()).toHaveLength(1);

    peer.channel.receive(jpegFrame(1));
    await flush();
    fixture.detectChanges();
    expect(root.querySelector('.notice')).toBeNull();
    vi.advanceTimersByTime(250);
    expect(requests()).toHaveLength(2);
  });

  it('keeps the locked notice stable, not a failure, when the PC closes the session after locking', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { accountId, fixture, peer, root, open } = setup();
    await open();

    peer.channel.receive('{"k":"s.state","state":"locked"}');
    peer.channel.dispatchEvent(new Event('close'));
    fixture.detectChanges();
    expect(root.querySelector('.notice')).toBeNull();
    expect(root.textContent).not.toContain('Não foi possível');
    // Reopening by itself: the loading light instead of a button or a technical notice.
    expect(root.querySelector('.loading')).not.toBeNull();

    // Before the first automatic reopen nothing changes on screen.
    vi.advanceTimersByTime(LOCKED_RETRY_DELAYS_MS[0] - 1);
    fixture.detectChanges();
    expect(root.querySelector('.notice')).toBeNull();
    expect(root.querySelector('.loading')).not.toBeNull();

    accountId.set('conta-2');
    fixture.detectChanges();
    expect(root.querySelector('.notice')).toBeNull();
  });

  describe('Windows secure desktop (lock screen, UAC or password prompt)', () => {
    /** Reopening by itself: the loading light, with no notice and no button. */
    const expectReopening = (root: HTMLElement) => {
      expect(root.querySelector('.notice')).toBeNull();
      expect(root.querySelector('.loading')).not.toBeNull();
    };

    async function lockedAfterOpen() {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = setup();
      await harness.open();
      harness.peer.channel.receive('{"k":"s.state","state":"locked"}');
      harness.peer.channel.dispatchEvent(new Event('close'));
      harness.fixture.detectChanges();
      return harness;
    }

    it('reopens the screen by itself once the secure desktop goes away', async () => {
      const harness = await lockedAfterOpen();
      const { fixture, root, signaling, createPeer } = harness;
      expectReopening(root);
      const next = new FakeConnection();
      createPeer.mockImplementation(() => next);

      await vi.advanceTimersByTimeAsync(LOCKED_RETRY_DELAYS_MS[0] - 1);
      expect(signaling.offer).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await flush();
      fixture.detectChanges();
      expect(signaling.offer).toHaveBeenCalledTimes(2);
      // The attempt keeps the same loading light instead of flashing a notice.
      expectReopening(root);

      next.channel.receive(JSON.stringify(MONITOR));
      fixture.detectChanges();
      expectReopening(root);
      next.channel.receive(jpegFrame(1));
      await flush();
      fixture.detectChanges();
      expect(root.querySelector('.notice')).toBeNull();
      expect(root.querySelector('button.ask')).toBeNull();
    });

    it('waits longer between attempts while the PC stays on the secure desktop', async () => {
      const harness = await lockedAfterOpen();
      const { signaling, createPeer } = harness;
      const peers: FakeConnection[] = [];
      createPeer.mockImplementation(() => {
        const peer = new FakeConnection();
        peers.push(peer);
        return peer;
      });

      await vi.advanceTimersByTimeAsync(LOCKED_RETRY_DELAYS_MS[0]);
      await flush();
      expect(signaling.offer).toHaveBeenCalledTimes(2);
      peers[0].channel.receive('{"k":"s.state","state":"locked"}');
      peers[0].channel.dispatchEvent(new Event('close'));

      await vi.advanceTimersByTimeAsync(LOCKED_RETRY_DELAYS_MS[1] - 1);
      expect(signaling.offer).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      await flush();
      expect(signaling.offer).toHaveBeenCalledTimes(3);
    });

    it('never gives up: it goes on trying at the longest wait, with only the icon on show', async () => {
      const harness = await lockedAfterOpen();
      const { fixture, root, signaling, createPeer } = harness;
      createPeer.mockImplementation(() => {
        const peer = new FakeConnection();
        // Still on the secure desktop: every attempt is answered as locked and closed.
        peer.setRemoteDescription = async () => {
          peer.channel.dispatchEvent(new Event('open'));
          queueMicrotask(() => {
            peer.channel.receive('{"k":"s.state","state":"locked"}');
            peer.channel.dispatchEvent(new Event('close'));
          });
        };
        return peer;
      });

      await vi.advanceTimersByTimeAsync(LONG_MS + 60_000);
      await flush();
      const attempts = signaling.offer.mock.calls.length;
      await vi.advanceTimersByTimeAsync(LONG_MS);
      await flush();
      expect(signaling.offer.mock.calls.length).toBeGreaterThanOrEqual(
        attempts + Math.floor(LONG_MS / 20_000) - 1,
      );
      fixture.detectChanges();
      expect(harness.icon()).not.toBeNull();
      expect(root.querySelector('.notice')).toBeNull();
    });

    const setVisibility = (state: DocumentVisibilityState) => {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
      document.dispatchEvent(new Event('visibilitychange'));
    };

    it('stops while the page is hidden and tries at once when it comes back', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { fixture, root, peer: first, signaling, createPeer, open } = setup();
      await open(TWO_MONITORS);
      first.channel.receive(jpegFrame(1));
      await flush();
      fixture.detectChanges();
      root.querySelectorAll<HTMLButtonElement>('.monitors button')[0].click();
      first.channel.receive('{"k":"s.state","state":"locked"}');
      first.channel.dispatchEvent(new Event('close'));
      createPeer.mockImplementation(() => {
        const peer = new FakeConnection();
        peer.setRemoteDescription = async () => {
          peer.channel.dispatchEvent(new Event('open'));
          queueMicrotask(() => {
            peer.channel.receive('{"k":"s.state","state":"locked"}');
            peer.channel.dispatchEvent(new Event('close'));
          });
        };
        return peer;
      });
      await vi.advanceTimersByTimeAsync(LONG_MS + 60_000);
      await flush();
      const attempts = signaling.offer.mock.calls.length;

      setVisibility('hidden');
      await vi.advanceTimersByTimeAsync(LONG_MS);
      expect(signaling.offer).toHaveBeenCalledTimes(attempts);

      const next = new FakeConnection();
      createPeer.mockImplementation(() => next);
      setVisibility('visible');
      await vi.advanceTimersByTimeAsync(0);
      await flush();
      expect(signaling.offer).toHaveBeenCalledTimes(attempts + 1);
      next.channel.receive(JSON.stringify(TWO_MONITORS));
      expect(JSON.parse(next.channel.send.mock.calls.at(-1)![0])).toMatchObject({ monitor: 3 });
    });

    it('keeps the chosen monitor when the page comes back while still locked', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { fixture, root, peer, createPeer, open } = setup();
      await open(TWO_MONITORS);
      peer.channel.receive(jpegFrame(1));
      await flush();
      fixture.detectChanges();
      root.querySelectorAll<HTMLButtonElement>('.monitors button')[0].click();
      peer.channel.receive('{"k":"s.state","state":"locked"}');
      peer.channel.dispatchEvent(new Event('close'));
      fixture.detectChanges();
      const next = new FakeConnection();
      createPeer.mockImplementation(() => next);

      setVisibility('hidden');
      setVisibility('visible');
      await vi.advanceTimersByTimeAsync(LOCKED_RETRY_DELAYS_MS[0]);
      await flush();
      next.channel.receive(JSON.stringify(TWO_MONITORS));

      expect(JSON.parse(next.channel.send.mock.calls.at(-1)![0])).toMatchObject({
        k: 's.get',
        monitor: 3,
      });
    });

    it('tries at once when the direct channel that went away with the lock is back', async () => {
      const harness = await lockedAfterOpen();
      const { fixture, parent, signaling } = harness;
      parent.set(null);
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(LONG_MS);
      fixture.detectChanges();
      expect(signaling.offer).toHaveBeenCalledTimes(1);

      parent.set('sessao-pc-2');
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(0);
      await flush();
      expect(signaling.offer).toHaveBeenCalledTimes(2);
    });

    it('cancels the recovery when the page is left after coming back', async () => {
      const harness = await lockedAfterOpen();
      const { signaling } = harness;

      setVisibility('hidden');
      setVisibility('visible');
      window.dispatchEvent(new Event('pagehide'));
      setVisibility('hidden');
      setVisibility('visible');
      await vi.advanceTimersByTimeAsync(LONG_MS);

      expect(signaling.offer).toHaveBeenCalledTimes(1);
    });

    it('does not reopen after the owner stopped sharing on the PC', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { peer, signaling, open } = setup();
      await open();
      peer.channel.receive('{"k":"s.state","state":"stopped"}');
      peer.channel.dispatchEvent(new Event('close'));

      await vi.advanceTimersByTimeAsync(LONG_MS);
      expect(signaling.offer).toHaveBeenCalledTimes(1);
    });

    it('stops trying when the screen is stopped during an automatic attempt', async () => {
      const harness = await lockedAfterOpen();
      const { signaling, createPeer, stop } = harness;
      createPeer.mockImplementation(() => new FakeConnection());

      await vi.advanceTimersByTimeAsync(LOCKED_RETRY_DELAYS_MS[0]);
      await flush();
      stop();

      await vi.advanceTimersByTimeAsync(LONG_MS);
      expect(signaling.offer).toHaveBeenCalledTimes(2);
    });
  });

  it('respects a stop made at the PC: only the icon, no new session by itself, and a tap asks again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, peer, root, action, icon, status, signaling, open } = setup();
    fixture.componentRef.setInput('warm', true);
    await open();

    peer.channel.receive('{"k":"s.state","state":"stopped"}');
    peer.channel.dispatchEvent(new Event('close'));
    fixture.detectChanges();
    expect(root.querySelector('.note')).toBeNull();
    expect(icon()).not.toBeNull();
    expect(status()).toContain('encerrada no PC');
    expect(signaling.close).toHaveBeenCalledWith('sessao-tela', true);

    // A renovação automática não sai depois da parada.
    vi.advanceTimersByTime(LONG_MS);
    window.dispatchEvent(new Event('online'));
    fixture.detectChanges();
    await flush();
    expect(signaling.offer).toHaveBeenCalledTimes(1);

    // Pedir de novo é uma visualização nova, sem o aviso antigo.
    action().click();
    await flush();
    fixture.detectChanges();
    expect(signaling.offer).toHaveBeenCalledTimes(2);
    expect(status()).not.toContain('encerrada no PC');
  });

  it('treats a renewal that the PC tray already stopped as stopped, even before any monitor list', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, peer, action, status, signaling } = setup();
    action().click();
    await flush();

    // A renovação de uma visualização parada só traz o aviso, sem `s.mon`, e o PC fecha a sessão.
    peer.channel.receive('{"k":"s.state","state":"stopped"}');
    fixture.detectChanges();
    expect(status()).toContain('encerrada no PC');
    vi.advanceTimersByTime(30_000);
    await flush();
    fixture.detectChanges();
    expect(status()).toContain('encerrada no PC');
    expect(signaling.offer).toHaveBeenCalledTimes(1);
  });

  it('still fails when the session closes without a locked state', async () => {
    const { fixture, peer, root, open } = setup();
    await open();
    peer.channel.dispatchEvent(new Event('close'));
    fixture.detectChanges();
    expect(fixture.componentInstance['phase']()).toBe('failed');
    expect(root.querySelector('.note')).toBeNull();
  });

  it('treats the pending request as lost when the monitor in use disappears from s.mon', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, peer, requests, action } = setup();
    action().click();
    await flush();
    peer.channel.receive(JSON.stringify(TWO_MONITORS));
    fixture.detectChanges();
    expect(requests().map((r) => r['monitor'])).toEqual([7]);

    // O monitor 7 sumiu: o PC descarta o pedido sem responder e o cliente não espera por ele.
    peer.channel.receive(
      JSON.stringify({
        k: 's.mon',
        monitors: [{ id: 3, width: 1280, height: 1024, primary: true }],
      }),
    );
    expect(requests().map((r) => r['monitor'])).toEqual([7, 3]);
    expect(requests()[1]['reset']).toBe(true);

    peer.channel.receive(jpegFrame(1));
    await flush();
    fixture.detectChanges();
    vi.advanceTimersByTime(9_000);
    expect(requests().length).toBeGreaterThanOrEqual(2);
    expect(peer.close).not.toHaveBeenCalled();
  });

  it.each([
    {
      outcome: 'keeps the selected secondary monitor',
      announcement: {
        ...TWO_MONITORS,
        monitors: [TWO_MONITORS.monitors[1], { ...TWO_MONITORS.monitors[0], width: 1024 }],
      },
      expectedMonitor: 3,
      expectedWidth: 1024,
    },
    {
      outcome: 'falls back to the primary monitor when the selected one is gone',
      announcement: {
        ...MONITOR,
        monitors: [{ id: 5, width: 1024, height: 768, primary: false }, ...MONITOR.monitors],
      },
      expectedMonitor: 7,
      expectedWidth: 1280,
    },
  ])('reopens the session before the 90 s limit and $outcome', async (scenario) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, peer, createPeer, root, signaling, action, requests } = setup();
    const renewedPeer = new FakeConnection();
    createPeer.mockReturnValueOnce(peer).mockReturnValueOnce(renewedPeer);
    action().click();
    await flush();
    peer.channel.receive(JSON.stringify(TWO_MONITORS));
    fixture.detectChanges();
    fixture.componentInstance['selectMonitor'](3);

    // O PC responde aos pedidos até a renovação automática aos 75 s.
    for (let second = 0; second < 74; second++) {
      vi.advanceTimersByTime(1_000);
      peer.channel.receive(jpegFrame(second));
      await flush();
    }
    expect(requests().at(-1)?.['monitor']).toBe(3);
    expect(signaling.offer).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    await flush(60);
    fixture.detectChanges();
    // A sessão em uso só fecha depois de a nova pintar.
    expect(signaling.close).not.toHaveBeenCalled();
    expect(signaling.offer).toHaveBeenCalledTimes(2);
    expect(root.textContent).not.toContain('Não foi possível');
    expect(requests(renewedPeer)).toHaveLength(0);

    renewedPeer.channel.receive(JSON.stringify(scenario.announcement));
    fixture.detectChanges();
    expect(requests(renewedPeer)).toEqual([
      expect.objectContaining({ monitor: scenario.expectedMonitor, width: scenario.expectedWidth }),
    ]);
    expect(root.querySelector('.notice')).toBeNull();
  });

  it('counts the 75 s renewal from the accepted offer, not from the first s.mon', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { peer, signaling, action } = setup();
    action().click();
    await flush();
    // O primeiro s.mon demora 18 s (dentro dos 20 s de espera inicial).
    vi.advanceTimersByTime(18_000);
    peer.channel.receive(JSON.stringify(MONITOR));
    for (let second = 18; second < 74; second++) {
      vi.advanceTimersByTime(1_000);
      peer.channel.receive(jpegFrame(second));
      await flush();
    }
    expect(signaling.offer).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    await flush(60);
    expect(signaling.offer).toHaveBeenCalledTimes(2);
  });

  it('judges a lost request by the requested monitor, not the selected one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, peer, requests, action } = setup();
    action().click();
    await flush();
    peer.channel.receive(JSON.stringify(TWO_MONITORS));
    fixture.detectChanges();
    expect(requests().map((r) => r['monitor'])).toEqual([7]);

    // Pedido pendente do monitor 7; o usuário escolhe o 3, que some: o pedido do 7 continua valendo.
    fixture.componentInstance['selectMonitor'](3);
    peer.channel.receive(
      JSON.stringify({
        k: 's.mon',
        monitors: [{ id: 7, width: 1920, height: 1080, primary: true }],
      }),
    );
    expect(requests()).toHaveLength(1);
    peer.channel.receive(jpegFrame(1));
    await flush();
    vi.advanceTimersByTime(0);
    expect(requests().map((r) => r['monitor'])).toEqual([7, 7]);
  });

  it('drops the pending request when the requested monitor disappears even if another is selected', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, peer, requests, action } = setup();
    action().click();
    await flush();
    peer.channel.receive(JSON.stringify(TWO_MONITORS));
    fixture.detectChanges();

    // Pedido pendente do monitor 7; o usuário escolhe o 3 e o 7 some: o PC descartou o pedido, que é dado como perdido.
    fixture.componentInstance['selectMonitor'](3);
    peer.channel.receive(
      JSON.stringify({
        k: 's.mon',
        monitors: [{ id: 3, width: 1280, height: 1024, primary: true }],
      }),
    );
    expect(requests().map((r) => r['monitor'])).toEqual([7, 3]);
    expect(requests()[1]['reset']).toBe(true);
  });

  it('does not reopen after the screen was stopped', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { signaling, stop, open } = setup();
    await open();
    stop();
    vi.advanceTimersByTime(120_000);
    await flush();
    expect(signaling.offer).toHaveBeenCalledTimes(1);
  });

  it('refuses an image whose size differs from the frame header', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 8000, height: 6000, close: vi.fn() })),
    );
    const { fixture, peer, open } = setup();
    await open();
    peer.channel.receive(jpegFrame(1));
    await flush();
    fixture.detectChanges();
    expect(drawImage).not.toHaveBeenCalled();
    expect(fixture.componentInstance['phase']()).toBe('failed');
  });

  it('recusa dimensões divergentes no SOF antes de chamar o decodificador', async () => {
    const { fixture, peer, open } = setup();
    await open();
    peer.channel.receive(jpegFrame(1, { jpegWidth: 641 }));
    await flush();
    fixture.detectChanges();
    expect(createImageBitmap).not.toHaveBeenCalled();
    expect(fixture.componentInstance['phase']()).toBe('failed');
  });

  it.each([
    { monitorWidth: 1920, monitorHeight: 1081, width: 1280, height: 722 },
    { monitorWidth: 100, monitorHeight: 400, width: 101, height: 400 },
    { monitorWidth: 100, monitorHeight: 400, width: 100, height: 401 },
  ])(
    'rejects $width × $height before decoding for a $monitorWidth × $monitorHeight monitor',
    async ({ monitorWidth, monitorHeight, width, height }) => {
      const { fixture, peer, action } = setup();
      action().click();
      await flush();
      peer.channel.receive(
        JSON.stringify({
          ...MONITOR,
          monitors: [{ ...MONITOR.monitors[0], width: monitorWidth, height: monitorHeight }],
        }),
      );
      fixture.detectChanges();
      peer.channel.receive(jpegFrame(1, { width, height }));
      await flush();
      fixture.detectChanges();

      expect(createImageBitmap).not.toHaveBeenCalled();
      expect(drawImage).not.toHaveBeenCalled();
      expect(fixture.componentInstance['phase']()).toBe('failed');
    },
  );

  it('decodes and paints a frame at the rounded height limit of the requested width', async () => {
    const width = 1280;
    const height = 721;
    const bitmap = { width, height, close: vi.fn() };
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => bitmap),
    );
    const { fixture, peer, root, action } = setup();
    action().click();
    await flush();
    peer.channel.receive(
      JSON.stringify({
        ...MONITOR,
        monitors: [{ ...MONITOR.monitors[0], height: 1081 }],
      }),
    );
    fixture.detectChanges();
    peer.channel.receive(jpegFrame(1, { width, height }));
    await flush();

    expect(createImageBitmap).toHaveBeenCalledTimes(1);
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0);
    expect(root.querySelector('.notice')).toBeNull();
  });

  it('shows the elevated window notice', async () => {
    const { fixture, peer, root, open } = setup();
    await open();
    peer.channel.receive('{"k":"s.state","state":"elevated"}');
    fixture.detectChanges();
    // Nothing is written because the image did not open yet.
    expect(root.querySelector('.note')).toBeNull();
    peer.channel.receive(jpegFrame(1));
    await flush();
    fixture.detectChanges();
    expect(root.querySelector('.notice')?.textContent).toContain('administrador');
  });

  it('stops pulling and closes the session when the page is hidden, with no grace', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, peer, signaling, requests, open } = setup();
    fixture.componentRef.setInput('hiddenGraceMs', 0);
    await open();

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(peer.channel.close).toHaveBeenCalled();
    expect(peer.close).toHaveBeenCalled();
    expect(signaling.close).toHaveBeenCalledWith('sessao-tela', true);

    peer.channel.receive(jpegFrame(1));
    await flush();
    vi.advanceTimersByTime(5_000);
    expect(requests()).toHaveLength(1);
  });

  it('keeps the loading light until the first frame arrives, not just the monitor list', async () => {
    const { root, peer, fixture, open } = setup();
    await open();
    expect(root.querySelector('.loading')).not.toBeNull();
    peer.channel.receive(jpegFrame(1));
    await flush();
    fixture.detectChanges();
    expect(root.querySelector('button.ask')).toBeNull();
  });

  it('rests the loading light for sweepGapMs after each lap and then starts the next lap', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { root, fixture, open } = setup();
    fixture.componentRef.setInput('sweepGapMs', 250);
    await open();
    const light = () => root.querySelector<HTMLElement>('.loading .edge .ui-sweep')!;
    const lapEnd = (name: string) => {
      const event = new Event('animationend');
      Object.defineProperty(event, 'animationName', { value: name });
      light().dispatchEvent(event);
      fixture.detectChanges();
    };
    expect(light().classList).toContain('sweep');
    // The fade-in phase ending is not the end of a lap.
    lapEnd('ring-sweep-in');
    expect(light().classList).toContain('sweep');
    lapEnd('ring-sweep-out');
    expect(light().classList).not.toContain('sweep');
    vi.advanceTimersByTime(249);
    fixture.detectChanges();
    expect(light().classList).not.toContain('sweep');
    vi.advanceTimersByTime(1);
    fixture.detectChanges();
    expect(light().classList).toContain('sweep');
  });

  it('fills the free height on show with the keys open or closed; only the closed arrow needs room', () => {
    const { root, fixture } = setup();
    const shell = () => root.querySelector('.shell')!.classList;
    fixture.componentRef.setInput('warm', true);
    fixture.detectChanges();
    expect(shell()).toContain('grow');
    expect(shell()).not.toContain('under-arrow');
    fixture.componentRef.setInput('grow', true);
    fixture.detectChanges();
    expect(shell()).toContain('under-arrow');
    // Lying sideways the image has its own fit.
    fixture.componentRef.setInput('grow', false);
    fixture.componentRef.setInput('fit', true);
    fixture.detectChanges();
    expect(shell()).not.toContain('grow');
  });

  it('grows the screen area only when the host asks for it', () => {
    const { root, fixture } = setup();
    const shell = () => root.querySelector('.shell')!;
    expect(shell().classList).not.toContain('grow');
    fixture.componentRef.setInput('grow', true);
    fixture.detectChanges();
    expect(shell().classList).toContain('grow');
  });

  it('reopens after the background even when the direct channel is still reconnecting at that moment', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, createPeer, parent, open } = setup();
    fixture.componentRef.setInput('hiddenGraceMs', 0);
    await open();
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    parent.set(null);
    fixture.detectChanges();
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(createPeer).toHaveBeenCalledOnce();

    parent.set('sessao-pc');
    fixture.detectChanges();
    await flush();
    expect(createPeer).toHaveBeenCalledTimes(2);
  });

  it('does not reopen after the background once the latency probe stopped it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, createPeer, parent, open } = setup();
    await open();
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    parent.set(null);
    fixture.detectChanges();
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    // While it waits to reopen, the owner's latency probe takes the screen. Once stopped, neither the channel coming back nor
    // the probe ending reopens it.
    fixture.detectChanges();
    const lease = TestBed.inject(PcScreenProbeLease);
    lease.begin();
    fixture.detectChanges();
    parent.set('sessao-pc');
    fixture.detectChanges();
    await flush();
    lease.end();
    fixture.detectChanges();
    await flush();
    expect(createPeer).toHaveBeenCalledOnce();
  });

  it('stops pulling and closes the session when the page is destroyed', async () => {
    const { fixture, peer, signaling, open } = setup();
    await open();
    fixture.destroy();
    expect(peer.close).toHaveBeenCalled();
    expect(signaling.close).toHaveBeenCalledWith('sessao-tela', true);
  });

  it('closes the screen when the permission is lost', async () => {
    const { fixture, allowed, peer, open } = setup();
    await open();
    allowed.set(false);
    fixture.detectChanges();
    expect(peer.close).toHaveBeenCalled();
  });

  it('fails, with nothing written, when the PC does not answer in time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, root, open } = setup();
    await open();
    vi.advanceTimersByTime(10_500);
    fixture.detectChanges();
    expect(fixture.componentInstance['phase']()).toBe('failed');
    expect(root.querySelector('.note')).toBeNull();
  });

  describe('failure causes', () => {
    type Harness = ReturnType<typeof setup>;

    const codes = ({ telemetry }: Harness) => telemetry.record.mock.calls.map(([e]) => e.code);
    const notice = ({ fixture, root }: Harness) => {
      fixture.detectChanges();
      return root.querySelector('.notice')?.textContent ?? '';
    };
    function connection({ peer }: Harness, state: RTCPeerConnectionState): void {
      peer.connectionState = state;
      peer.dispatchEvent(new Event('connectionstatechange'));
    }
    async function click(harness: Harness): Promise<void> {
      harness.action().click();
      await flush();
    }

    function expectFailure(
      harness: Harness,
      code: string,
      transport: 'cloud' | 'direct' = 'direct',
    ): void {
      expect(harness.telemetry.record.mock.calls).toEqual([
        [{ kind: 'command-failure', module: 'pc', code, transport }],
      ]);
      expect(safeCode(code)).toBe(code);
      // The cause goes to the telemetry; on the page only the icon says it.
      expect(notice(harness)).toBe('');
      expect(harness.icon()).not.toBeNull();
    }

    it.each<[string, (h: Harness) => void]>([
      ['screen.channel-closed', (h) => emit(h, 'close')],
      ['screen.channel-error', (h) => emit(h, 'error')],
      ['screen.connection-failed', (h) => connection(h, 'failed')],
      ['screen.invalid-message', (h) => h.peer.channel.receive('SEGREDO')],
      [
        'screen.direct-lost',
        (h) => {
          h.parent.set(null);
          h.fixture.detectChanges();
        },
      ],
    ])('reports %s once for the active session', async (code, breakIt) => {
      const harness = setup();
      await harness.open();
      breakIt(harness);
      emit(harness, 'error');
      emit(harness, 'close');
      connection(harness, 'failed');

      expectFailure(harness, code);
    });

    it.each([
      ['device-pending', 'Para ver a tela, aprove este aparelho no PC.'],
      [
        'device-unknown',
        'O PC ainda não reconheceu este aparelho. Toque na tela para tentar de novo.',
      ],
    ] as const)(
      'says what to do when the reopen after a drop is refused as %s',
      async (kind, text) => {
        const harness = setup();
        await harness.open();
        harness.parent.set(null);
        harness.fixture.detectChanges();
        harness.direct.pcOfferRefusal.set(kind);
        harness.direct.pcOpenFailure.set(kind);

        expect(notice(harness)).toContain(text);
        harness.fixture.detectChanges();
        harness.action().click();
        expect(harness.store.requestApproval).toHaveBeenCalledTimes(1);
        expect(codes(harness)).toEqual(['screen.direct-lost']);
      },
    );

    it('says what to do when the screen channel drops before the refused reopen', async () => {
      const harness = setup();
      await harness.open();
      emit(harness, 'close');
      harness.parent.set(null);
      harness.fixture.detectChanges();
      harness.direct.pcOfferRefusal.set('device-pending');
      harness.direct.pcOpenFailure.set('device-pending');

      expect(notice(harness)).toContain('Para ver a tela, aprove este aparelho no PC.');
      expect(codes(harness)).toEqual(['screen.channel-closed']);
    });

    it.each([
      ['stopped', 'device-pending', 'aprove este aparelho no PC'],
      ['stopped', 'device-unknown', 'ainda não reconheceu este aparelho'],
      ['locked', 'device-pending', 'aprove este aparelho no PC'],
      ['locked', 'device-unknown', 'ainda não reconheceu este aparelho'],
    ] as const)(
      'a tap asks for the approval when %s and the reopen is refused as %s',
      async (state, kind, text) => {
        const harness = setup();
        await harness.open();
        harness.peer.channel.receive(JSON.stringify({ k: 's.state', state }));
        emit(harness, 'close');
        harness.parent.set(null);
        harness.direct.pcOfferRefusal.set(kind);
        harness.direct.pcOpenFailure.set(kind);

        expect(notice(harness)).toContain(text);
        harness.action().click();
        expect(harness.store.requestApproval).toHaveBeenCalledTimes(1);
      },
    );

    function emit({ peer }: Harness, type: 'close' | 'error'): void {
      peer.channel.dispatchEvent(new Event(type));
    }

    it('reports the permission lost while the screen is open', async () => {
      const harness = setup();
      await harness.open();
      harness.allowed.set(false);
      harness.fixture.detectChanges();
      expect(codes(harness)).toEqual(['screen.access-lost']);
    });

    it.each<[string, number]>([
      ['screen.start-timeout', 20_000],
      ['screen.frame-timeout', 10_000],
    ])('reports %s', async (code, wait) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = setup();
      if (code === 'screen.frame-timeout') await harness.open();
      else await click(harness);
      vi.advanceTimersByTime(wait + 500);
      expectFailure(harness, code);
    });

    it('reports a frame that cannot be drawn without the decoder message', async () => {
      vi.mocked(createImageBitmap).mockRejectedValueOnce(new Error('SEGREDO'));
      const harness = setup();
      await harness.open();
      harness.peer.channel.receive(jpegFrame(1));
      await flush();
      expectFailure(harness, 'screen.frame-paint');
    });

    it.each<[string, string, (h: Harness) => void]>([
      [
        'screen.setup',
        'factory',
        (h) =>
          h.createPeer.mockImplementationOnce(() => {
            throw new Error('SEGREDO');
          }),
      ],
      [
        'screen.local-offer',
        'offer creation',
        (h) => vi.spyOn(h.peer, 'createOffer').mockRejectedValueOnce(new Error('SEGREDO')),
      ],
      [
        'screen.scope-missing',
        'granted scopes',
        (h) =>
          h.signaling.offer.mockResolvedValueOnce({
            sessionId: 'sessao-tela',
            sdp: 'RESPOSTA',
            token: 'autorizacao-tela',
            scopes: ['pc'],
          }),
      ],
      [
        'screen.remote-answer',
        'remote answer',
        (h) => vi.spyOn(h.peer, 'setRemoteDescription').mockRejectedValueOnce(new Error('SEGREDO')),
      ],
      [
        'screen.auth-send',
        'authorization',
        (h) =>
          h.peer.channel.send.mockImplementationOnce(() => {
            throw new Error('SEGREDO');
          }),
      ],
    ])('reports %s when the %s step fails', async (code, _step, arrange) => {
      const harness = setup();
      arrange(harness);
      await click(harness);
      expectFailure(harness, code);
    });

    it('reports a frame request that cannot be sent', async () => {
      const harness = setup();
      await click(harness);
      harness.peer.channel.send.mockImplementationOnce(() => {
        throw new Error('SEGREDO');
      });
      harness.peer.channel.receive(JSON.stringify(MONITOR));
      expectFailure(harness, 'screen.request-send');
    });

    it.each<[string, number]>([
      ['screen.offer-offline', 503],
      ['screen.offer-network', 0],
    ])('reports %s when the offer request fails', async (code, status) => {
      const harness = setup();
      harness.signaling.offer.mockRejectedValueOnce(
        new HttpErrorResponse({ status, error: { detail: 'SEGREDO' } }),
      );
      await click(harness);
      expectFailure(harness, code, 'cloud');
    });

    it.each<[string, string]>([
      ['pc-direct-forbidden', 'screen.forbidden'],
      ['pc-device-pending', 'screen.device-pending'],
      ['pc-device-denied', 'screen.device-denied'],
      ['pc-device-unknown', 'screen.device-unknown'],
    ])('reports the known refusal %s', async (kind, code) => {
      const harness = setup();
      harness.signaling.offer.mockRejectedValueOnce(
        new HttpErrorResponse({
          status: 403,
          error: { type: `https://uniover.dev/problems/${kind}`, title: 'recusada', status: 403 },
        }),
      );
      await click(harness);
      expect(harness.telemetry.record.mock.calls).toEqual([
        [{ kind: 'command-failure', module: 'pc', code, transport: 'cloud' }],
      ]);
      expect(safeCode(code)).toBe(code);
    });

    it('counts each new session that fails', async () => {
      const harness = setup();
      harness.signaling.offer.mockRejectedValue(new HttpErrorResponse({ status: 0 }));
      await click(harness);
      await click(harness);
      expect(codes(harness)).toEqual(['screen.offer-network', 'screen.offer-network']);
    });

    it('ignores an offer that fails after the screen was stopped', async () => {
      const harness = setup();
      let reject!: (error: unknown) => void;
      harness.signaling.offer.mockReturnValueOnce(
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
      );
      await click(harness);
      harness.stop();
      reject(new HttpErrorResponse({ status: 503 }));
      await flush();
      expect(harness.telemetry.record).not.toHaveBeenCalled();
      expect(notice(harness)).toBe('');
    });

    it.each<[string, (h: Harness) => void]>([
      ['the screen is stopped', (h) => h.stop()],
      ['the page is destroyed', (h) => h.fixture.destroy()],
      ['the page is left', () => window.dispatchEvent(new Event('pagehide'))],
      [
        'the page is hidden',
        () => {
          vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
          document.dispatchEvent(new Event('visibilitychange'));
        },
      ],
      [
        'the account changes',
        (h) => {
          h.accountId.set('conta-2');
          h.parent.set(null);
          h.fixture.detectChanges();
        },
      ],
      [
        'the PC closes a locked session',
        (h) => h.peer.channel.receive('{"k":"s.state","state":"locked"}'),
      ],
    ])('reports nothing when %s', async (_name, end) => {
      const harness = setup();
      await harness.open();
      end(harness);
      emit(harness, 'error');
      emit(harness, 'close');
      connection(harness, 'failed');
      expect(harness.telemetry.record).not.toHaveBeenCalled();
    });

    it('reports nothing on the scheduled renewal', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = setup();
      await harness.open();
      for (let elapsed = 0; elapsed < 75_000; elapsed += 5_000) {
        harness.peer.channel.receive(jpegFrame(1));
        await flush();
        vi.advanceTimersByTime(5_000);
      }
      await flush();
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
      expect(harness.telemetry.record).not.toHaveBeenCalled();
    });

    it('stays live through a transient disconnected state and keeps drawing', async () => {
      const harness = setup();
      await harness.open();
      connection(harness, 'disconnected');
      expect(harness.peer.close).not.toHaveBeenCalled();
      connection(harness, 'connected');
      harness.peer.channel.receive(jpegFrame(1));
      await flush();

      expect(drawImage).toHaveBeenCalledTimes(1);
      expect(notice(harness)).toBe('');
      expect(harness.fixture.componentInstance['phase']()).toBe('live');
      expect(harness.telemetry.record).not.toHaveBeenCalled();
    });
  });
});
