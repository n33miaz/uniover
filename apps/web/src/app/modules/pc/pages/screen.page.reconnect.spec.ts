import { HttpErrorResponse } from '@angular/common/http';
import { RECONNECT_LIMIT_MS, START_TIMEOUT_MS } from '../data/screen-connection-state';
import {
  FakeConnection,
  flush,
  jpegFrame,
  MONITOR,
  restoreScreenStubs,
  setup,
  stubScreenImage,
} from './screen-page-test-kit';
import { warmLive } from './screen-page-warm-test-kit';

/** Past the time the page used to stop trying at. */
const LONG_MS = 10 * 60_000;

describe('Tela do PC (página)', () => {
  beforeEach(() => {
    stubScreenImage();
  });
  afterEach(restoreScreenStubs);

  describe('keeps the picture and reconnects by itself', () => {
    it('the last image gives way to the icon when the channel stays away, and the screen opens at once when it is back', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);
      harness.parent.set(null);
      harness.fixture.detectChanges();
      expect(harness.badge()).not.toBeNull();
      vi.advanceTimersByTime(60_000);
      await flush(60);
      harness.fixture.detectChanges();
      expect(harness.badge()).toBeNull();
      expect(harness.root.querySelector('.note')).toBeNull();
      expect(harness.icon()).not.toBeNull();

      harness.parent.set('sessao-pc-2');
      harness.fixture.detectChanges();
      await flush(60);
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
    });

    it('warm, a dropped session reconnects by itself, keeps the frame with a small reconnecting status and no failure notice', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);

      harness.peer.channel.dispatchEvent(new Event('close'));
      harness.fixture.detectChanges();
      expect(harness.canvas().width).toBe(640);
      expect(harness.badge()?.textContent).toContain('Reconectando');
      expect(harness.root.querySelector('.notice')).toBeNull();
      expect(harness.root.querySelector('.loading')).toBeNull();
      expect(harness.fixture.componentInstance.canReconnect()).toBe(false);
      // Each drop is still counted.
      expect(harness.telemetry.record).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'screen.channel-closed' }),
      );

      vi.advanceTimersByTime(1_000);
      await flush(60);
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
      next.channel.receive(JSON.stringify(MONITOR));
      next.channel.receive(jpegFrame(2));
      await flush();
      harness.fixture.detectChanges();
      expect(harness.badge()).toBeNull();
      expect(harness.root.querySelector('.notice')).toBeNull();
    });

    it('warm, the frame timeout and a failed connection also reconnect by themselves', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const second = new FakeConnection();
      const third = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(second).mockReturnValueOnce(third);

      // The PC stops answering: after the 10 s frame wait the session is replaced.
      vi.advanceTimersByTime(10_500);
      vi.advanceTimersByTime(1_000);
      await flush(60);
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
      second.channel.receive(JSON.stringify(MONITOR));
      second.channel.receive(jpegFrame(2));
      await flush();

      second.connectionState = 'failed';
      second.dispatchEvent(new Event('connectionstatechange'));
      vi.advanceTimersByTime(1_000);
      await flush(60);
      expect(harness.createPeer).toHaveBeenCalledTimes(3);
    });

    it('warm, never gives up: past the time of the last image it goes on trying every 20 s', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = await warmLive();
      harness.signaling.offer.mockRejectedValue(new HttpErrorResponse({ status: 503 }));

      harness.peer.channel.dispatchEvent(new Event('close'));
      const pass = async (ms: number) => {
        for (let spent = 0; spent < ms; spent += 500) {
          vi.advanceTimersByTime(500);
          harness.fixture.detectChanges();
          await flush(60);
        }
        harness.fixture.detectChanges();
      };
      await pass(RECONNECT_LIMIT_MS + 20_000);
      expect(harness.badge()).toBeNull();
      expect(harness.icon()).not.toBeNull();
      const offers = harness.signaling.offer.mock.calls.length;
      await pass(LONG_MS);
      expect(harness.signaling.offer.mock.calls.length - offers).toBeGreaterThanOrEqual(
        LONG_MS / 20_000 - 1,
      );
      expect(harness.root.querySelector('.note')).toBeNull();
    });

    it('warm, an attempt still open when the time of the last image ends is not cut', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const slow = new FakeConnection();
      const harness = await warmLive();
      harness.fixture.componentRef.setInput('reconnectLimitMs', 5_000);
      harness.createPeer.mockReturnValueOnce(slow);
      harness.peer.channel.dispatchEvent(new Event('close'));
      vi.advanceTimersByTime(0);
      harness.fixture.detectChanges();
      await flush(60);
      vi.advanceTimersByTime(6_000);
      expect(slow.close).not.toHaveBeenCalled();
      slow.channel.receive(JSON.stringify(MONITOR));
      slow.channel.receive(jpegFrame(2));
      await flush();
      harness.fixture.detectChanges();
      expect(harness.badge()).toBeNull();
      expect(harness.canvas().width).toBe(640);
    });

    it('warm, does not retry a refusal by itself', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = await warmLive();
      harness.signaling.offer.mockRejectedValue(
        new HttpErrorResponse({
          status: 403,
          error: {
            type: 'https://uniover.dev/problems/pc-direct-forbidden',
            title: 'recusada',
            status: 403,
          },
        }),
      );
      harness.peer.channel.dispatchEvent(new Event('close'));
      vi.advanceTimersByTime(1_000);
      await flush(60);
      vi.advanceTimersByTime(60_000);
      await flush(60);
      expect(harness.signaling.offer).toHaveBeenCalledTimes(2);
    });

    it.each([409, 503])(
      'warm, a first offer that fails with a %i is asked again',
      async (status) => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const harness = setup();
        harness.signaling.offer.mockRejectedValueOnce(new HttpErrorResponse({ status }));
        harness.fixture.componentRef.setInput('warm', true);
        harness.fixture.detectChanges();
        await flush(60);
        harness.fixture.detectChanges();
        expect(harness.root.querySelector('.note')).toBeNull();
        expect(harness.icon()).not.toBeNull();
        expect(harness.root.querySelector('.frame')!.textContent.trim()).toBe('');
        vi.advanceTimersByTime(0);
        harness.fixture.detectChanges();
        await flush(60);
        expect(harness.signaling.offer).toHaveBeenCalledTimes(2);
      },
    );

    it('warm, a first open the PC never answers is asked again after the start wait, one session at a time', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = setup();
      const peers: FakeConnection[] = [];
      harness.createPeer.mockImplementation(() => {
        expect(peers.every((peer) => peer.close.mock.calls.length > 0)).toBe(true);
        const peer = new FakeConnection();
        peers.push(peer);
        return peer;
      });
      harness.fixture.componentRef.setInput('warm', true);
      harness.fixture.detectChanges();
      for (let spent = 0; spent < 6 * START_TIMEOUT_MS; spent += 500) {
        await flush(60);
        vi.advanceTimersByTime(500);
        harness.fixture.detectChanges();
      }
      expect(peers.length).toBeGreaterThanOrEqual(4);
      expect(harness.icon()).not.toBeNull();
      expect(harness.root.querySelector('.note')).toBeNull();
    });

    it('warm, opens alone when the approval of a refused screen offer arrives', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = setup();
      harness.signaling.offer.mockRejectedValueOnce(
        new HttpErrorResponse({
          status: 403,
          error: { type: 'https://uniover.dev/problems/pc-device-pending' },
        }),
      );
      harness.fixture.componentRef.setInput('warm', true);
      harness.fixture.detectChanges();
      await flush(60);
      harness.fixture.detectChanges();
      expect(harness.root.querySelector('.note')?.textContent).toContain('aprove este aparelho');
      vi.advanceTimersByTime(20_000);
      harness.fixture.detectChanges();
      await flush(60);
      expect(harness.signaling.offer).toHaveBeenCalledTimes(2);
      harness.peer.channel.receive(JSON.stringify(MONITOR));
      harness.peer.channel.receive(jpegFrame(1));
      await flush();
      harness.fixture.detectChanges();
      expect(harness.root.querySelector('.note')).toBeNull();
      expect(harness.root.querySelector('canvas')!.width).toBe(640);
    });

    it('warm, the network coming back tries at once', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = await warmLive();
      harness.fixture.componentRef.setInput('reconnectDelaysMs', [15_000]);
      harness.createPeer.mockReturnValueOnce(new FakeConnection());
      harness.peer.channel.dispatchEvent(new Event('close'));
      vi.advanceTimersByTime(1_000);
      expect(harness.createPeer).toHaveBeenCalledTimes(1);
      window.dispatchEvent(new Event('online'));
      harness.fixture.detectChanges();
      await flush(60);
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
    });

    it('warm, asks for the direct channel again every 20 s while it is away, on show and not refused', () => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
      });
      const { fixture, direct } = setup({ connected: false });
      fixture.componentRef.setInput('warm', true);
      fixture.detectChanges();
      vi.advanceTimersByTime(60_000);
      expect(direct.retryNow).toHaveBeenCalledTimes(3);

      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      fixture.detectChanges();
      vi.advanceTimersByTime(60_000);
      expect(direct.retryNow).toHaveBeenCalledTimes(3);

      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      direct.pcOfferRefusal.set('forbidden');
      fixture.detectChanges();
      vi.advanceTimersByTime(60_000);
      window.dispatchEvent(new Event('online'));
      expect(direct.retryNow).toHaveBeenCalledTimes(3);
    });

    it('warm, waits for the direct channel to come back and reconnects with the frame kept', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);
      harness.parent.set(null);
      harness.fixture.detectChanges();
      vi.advanceTimersByTime(30_000);
      await flush(60);
      harness.fixture.detectChanges();
      expect(harness.createPeer).toHaveBeenCalledTimes(1);
      expect(harness.canvas().width).toBe(640);
      expect(harness.badge()).not.toBeNull();

      harness.parent.set('sessao-pc-2');
      harness.fixture.detectChanges();
      await flush(60);
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
      expect(harness.signaling.offer).toHaveBeenLastCalledWith(
        'OFERTA',
        expect.objectContaining({ parentSessionId: 'sessao-pc-2' }),
      );
    });

    it('the reconnecting status waits before it shows', async () => {
      const harness = await warmLive();
      harness.parent.set(null);
      harness.fixture.detectChanges();
      const style = getComputedStyle(harness.badge()!);
      expect(style.animationDelay).toBe('1.2s');
      expect(style.animationFillMode).toBe('backwards');
    });

    it('asks for a whole image when the canvas loses its content and keeps its size', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { canvas, peer, requests } = await warmLive({ blocks: true });
      vi.advanceTimersByTime(1_000);
      expect(requests().at(-1)).toMatchObject({ reset: false, base: 1 });

      // Lost with a request under way: the PC may still answer that nothing changed.
      canvas().dispatchEvent(new Event('contextlost'));
      peer.channel.receive(JSON.stringify({ k: 's.same', crc: 1 }));
      vi.advanceTimersByTime(0);
      expect(requests()).toHaveLength(3);
      expect(requests().at(-1)).toMatchObject({ reset: true });
      expect(requests().at(-1)).not.toHaveProperty('base');

      // What was drawn before the canvas came back is not on it.
      peer.channel.receive(jpegFrame(2));
      await flush();
      canvas().dispatchEvent(new Event('contextrestored'));
      expect(requests()).toHaveLength(4);
      expect(requests().at(-1)).toMatchObject({ reset: true });
      expect(requests().at(-1)).not.toHaveProperty('base');

      peer.channel.receive(jpegFrame(3));
      await flush();
      vi.advanceTimersByTime(1_000);
      expect(requests().at(-1)).toMatchObject({ reset: false, base: 3 });
      expect([canvas().width, canvas().height]).toEqual([640, 360]);
    });

    it('has no tips button between the switch and the screen controls', async () => {
      const harness = await warmLive();
      expect(harness.root.querySelector('app-quick-tour')).toBeNull();
      expect(harness.root.querySelector('button.info')).toBeNull();
    });
  });
});
