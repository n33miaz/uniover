import { RECONNECT_LIMIT_MS, RENEW_MS } from '../data/screen-connection-state';
import {
  FakeConnection,
  flush,
  jpegFrame,
  MONITOR,
  restoreScreenStubs,
  stubScreenImage,
} from './screen-page-test-kit';
import { turn, warmLive, type WarmHarness } from './screen-page-warm-test-kit';

describe('Tela do PC (página)', () => {
  beforeEach(() => {
    stubScreenImage();
  });
  afterEach(restoreScreenStubs);

  describe('keeps the picture and reconnects by itself', () => {
    it('a short trip to the background keeps the session and asks for the next frame on return', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = await warmLive();
      const visibility = vi.spyOn(document, 'visibilityState', 'get');
      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(harness.peer.close).not.toHaveBeenCalled();
      const asked = harness.requests().length;
      vi.advanceTimersByTime(5_000);
      expect(harness.requests()).toHaveLength(asked);

      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      harness.fixture.detectChanges();
      expect(harness.createPeer).toHaveBeenCalledOnce();
      expect(harness.requests().length).toBeGreaterThan(asked);
      expect(harness.canvas().width).toBe(640);
    });

    it('a long stay in the background closes the session after hiddenGraceMs and reopens with the frame kept', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.fixture.componentRef.setInput('hiddenGraceMs', 1_000);
      harness.createPeer.mockReturnValueOnce(next);
      const visibility = vi.spyOn(document, 'visibilityState', 'get');
      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(1_000);
      expect(harness.peer.close).toHaveBeenCalled();
      expect(harness.signaling.close).toHaveBeenCalledWith('sessao-tela', true);

      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      await flush(60);
      harness.fixture.detectChanges();
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
      expect(harness.canvas().width).toBe(640);
      expect(harness.root.querySelector('.loading')).toBeNull();
    });

    it.each<[string, (h: WarmHarness) => unknown]>([
      ['the session drops', (h) => h.peer.channel.dispatchEvent(new Event('close'))],
      ['the direct channel is renewed', (h) => h.parent.set('sessao-pc-2')],
      [
        'the direct channel drops',
        (h) => {
          h.parent.set(null);
          h.fixture.detectChanges();
          expect(h.badge()).toBeNull();
          h.parent.set('sessao-pc-2');
        },
      ],
      ['the renewal is due', () => vi.advanceTimersByTimeAsync(RENEW_MS)],
    ])(
      'in the background, when %s the session closes without a failure and reopens on return',
      async (_name, end) => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const harness = await warmLive();
        harness.fixture.componentRef.setInput('hiddenGraceMs', 10 * RENEW_MS);
        harness.createPeer.mockReturnValueOnce(new FakeConnection());
        const visibility = vi.spyOn(document, 'visibilityState', 'get');
        visibility.mockReturnValue('hidden');
        document.dispatchEvent(new Event('visibilitychange'));
        expect(harness.peer.close).not.toHaveBeenCalled();

        await end(harness);
        harness.fixture.detectChanges();
        await flush(60);
        expect(harness.peer.close).toHaveBeenCalledOnce();
        expect(harness.createPeer).toHaveBeenCalledOnce();
        expect(harness.badge()).toBeNull();
        expect(harness.telemetry.record).not.toHaveBeenCalled();

        visibility.mockReturnValue('visible');
        document.dispatchEvent(new Event('visibilitychange'));
        await flush(60);
        harness.fixture.detectChanges();
        expect(harness.createPeer).toHaveBeenCalledTimes(2);
        expect(harness.canvas().width).toBe(640);
      },
    );

    it('a session opened on return is not closed when the time of the hidden page would end', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);
      turn(harness, 'hidden');
      harness.parent.set(null);
      harness.fixture.detectChanges();
      vi.advanceTimersByTime(10_000);
      turn(harness, 'visible');
      harness.parent.set('sessao-pc-2');
      harness.fixture.detectChanges();
      vi.advanceTimersByTime(1_000);
      harness.fixture.detectChanges();
      await flush(60);
      next.channel.receive(JSON.stringify(MONITOR));
      // The PC answers every request until after the 30 s counted from the moment the page was hidden.
      for (let second = 12; second <= 32; second++) {
        next.channel.receive(jpegFrame(second));
        await flush();
        vi.advanceTimersByTime(1_000);
      }
      harness.fixture.detectChanges();
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
      expect(harness.peer.close).toHaveBeenCalledOnce();
      expect(next.close).not.toHaveBeenCalled();
      expect(harness.badge()).toBeNull();
    });

    it('back after a long time with the channel away, reconnects with the frame kept, no notice and no button', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(new FakeConnection());
      turn(harness, 'hidden');
      vi.advanceTimersByTime(31_000);
      harness.parent.set(null);
      turn(harness, 'visible');
      expect(harness.root.querySelector('.notice')).toBeNull();
      expect(harness.badge()).not.toBeNull();
      expect(harness.canvas().width).toBe(640);

      vi.advanceTimersByTime(5_000);
      harness.parent.set('sessao-pc-2');
      harness.fixture.detectChanges();
      await flush(60);
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
    });

    it('back after a long time with a channel that stays away, ends in the icon', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = await warmLive();
      turn(harness, 'hidden');
      vi.advanceTimersByTime(31_000);
      harness.parent.set(null);
      turn(harness, 'visible');
      vi.advanceTimersByTime(RECONNECT_LIMIT_MS);
      harness.fixture.detectChanges();
      expect(harness.badge()).toBeNull();
      expect(harness.root.querySelector('.note')).toBeNull();
      expect(harness.icon()).not.toBeNull();
    });

    it('back without the permission, reconnects nothing', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = await warmLive();
      turn(harness, 'hidden');
      vi.advanceTimersByTime(31_000);
      harness.allowed.set(false);
      turn(harness, 'visible');
      expect(harness.fixture.componentInstance['reconnecting']()).toBe(false);
    });

    it('a reconnect under way stops in the background and opens at once on return', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(new FakeConnection());
      harness.peer.channel.dispatchEvent(new Event('close'));
      harness.fixture.detectChanges();
      expect(harness.badge()).not.toBeNull();

      const visibility = vi.spyOn(document, 'visibilityState', 'get');
      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(60_000);
      harness.fixture.detectChanges();
      await flush(60);
      expect(harness.badge()).toBeNull();
      expect(harness.createPeer).toHaveBeenCalledOnce();

      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      await flush(60);
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
    });
  });
});
