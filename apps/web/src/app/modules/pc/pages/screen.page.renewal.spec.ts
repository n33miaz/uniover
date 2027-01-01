import { HttpErrorResponse } from '@angular/common/http';
import {
  FakeConnection,
  flush,
  jpegFrame,
  MONITOR,
  restoreScreenStubs,
  stubScreenImage,
} from './screen-page-test-kit';
import { untilRenewal, warmLive } from './screen-page-warm-test-kit';

describe('Tela do PC (página)', () => {
  beforeEach(() => {
    stubScreenImage();
  });
  afterEach(restoreScreenStubs);

  describe('keeps the picture and reconnects by itself', () => {
    it('the 75 s renewal keeps the last frame on screen, with no loading light, and the new session paints over it', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);
      expect(harness.canvas().width).toBe(640);

      // The PC answers every request up to the renewal at 75 s.
      for (let second = 2; second < 77; second++) {
        vi.advanceTimersByTime(1_000);
        harness.peer.channel.receive(jpegFrame(second));
        await flush();
      }
      await flush(60);
      harness.fixture.detectChanges();
      expect(harness.signaling.offer).toHaveBeenCalledTimes(2);
      expect(harness.canvas().width).toBe(640);
      expect(harness.root.querySelector<HTMLElement>('.stage')!.hidden).toBe(false);
      expect(harness.root.querySelector('.loading')).toBeNull();
      expect(harness.badge()).toBeNull();

      next.channel.receive(JSON.stringify(MONITOR));
      harness.fixture.detectChanges();
      expect(harness.requests(next)).toHaveLength(1);
    });

    it('the renewal closes the old session only after the new one painted', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);
      await untilRenewal(harness);
      expect(harness.signaling.offer).toHaveBeenCalledTimes(2);
      expect(harness.peer.close).not.toHaveBeenCalled();

      next.channel.receive(JSON.stringify(MONITOR));
      await flush();
      expect(harness.peer.close).not.toHaveBeenCalled();
      next.channel.receive(jpegFrame(1));
      await flush();
      harness.fixture.detectChanges();
      expect(harness.peer.close).toHaveBeenCalledOnce();
      expect(next.close).not.toHaveBeenCalled();
      expect(harness.badge()).toBeNull();
    });

    it('the PC closing the old session during a renewal is not a drop', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);
      await untilRenewal(harness);
      harness.peer.channel.dispatchEvent(new Event('close'));
      harness.fixture.detectChanges();
      expect(harness.badge()).toBeNull();
      expect(harness.root.querySelector('.notice')).toBeNull();
      expect(harness.telemetry.record).not.toHaveBeenCalled();

      next.channel.receive(JSON.stringify(MONITOR));
      next.channel.receive(jpegFrame(1));
      await flush();
      vi.advanceTimersByTime(5_000);
      harness.fixture.detectChanges();
      expect(harness.badge()).toBeNull();
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
    });

    it('the screen follows a renewed channel with the image kept, no notice and no failure', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);
      harness.direct.renewing.set(true);
      harness.peer.channel.dispatchEvent(new Event('close'));
      harness.fixture.detectChanges();
      expect(harness.badge()).toBeNull();

      harness.parent.set('sessao-pc-2');
      harness.direct.renewing.set(false);
      harness.fixture.detectChanges();
      await flush(60);
      expect(harness.signaling.offer).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ parentSessionId: 'sessao-pc-2' }),
      );
      next.channel.receive(JSON.stringify(MONITOR));
      next.channel.receive(jpegFrame(1));
      await flush();
      harness.fixture.detectChanges();
      expect(harness.badge()).toBeNull();
      expect(harness.root.querySelector('.notice')).toBeNull();
      expect(harness.telemetry.record).not.toHaveBeenCalled();
      expect(harness.peer.close).toHaveBeenCalledOnce();
    });

    it('a renewed screen that never answers becomes a reconnect, not a frozen image', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);
      harness.parent.set('sessao-pc-2');
      harness.fixture.detectChanges();
      await flush(60);
      vi.advanceTimersByTime(8_100);
      harness.fixture.detectChanges();
      expect(harness.badge()).not.toBeNull();
    });

    it('a tap refused while the session is replaced goes once more in the new one', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);
      await untilRenewal(harness);
      harness.peer.channel.dispatchEvent(new Event('close'));
      harness.direct.command.mockRejectedValueOnce(new HttpErrorResponse({ status: 400 }));
      const input = harness.fixture.componentInstance['screenInput'];
      vi.spyOn(input as unknown as { targetAt: () => unknown }, 'targetAt').mockReturnValue({
        m: 1,
      });
      input['tapAt']('LEFT', 'CLICK', { x: 1, y: 1 });
      await flush();
      expect(harness.direct.command).toHaveBeenCalledOnce();

      next.channel.receive(JSON.stringify(MONITOR));
      next.channel.receive(jpegFrame(1));
      await flush();
      vi.advanceTimersByTime(60);
      await flush();
      expect(harness.direct.command).toHaveBeenCalledTimes(2);
      harness.fixture.detectChanges();
      expect(harness.root.querySelector('.notice')).toBeNull();
    });

    it('a tap refused with no replacement on its way is not sent again', async () => {
      const harness = await warmLive();
      harness.direct.command.mockRejectedValueOnce(new HttpErrorResponse({ status: 400 }));
      const input = harness.fixture.componentInstance['screenInput'];
      vi.spyOn(input as unknown as { targetAt: () => unknown }, 'targetAt').mockReturnValue({
        m: 1,
      });
      input['tapAt']('LEFT', 'CLICK', { x: 1, y: 1 });
      await flush();
      expect(harness.direct.command).toHaveBeenCalledOnce();
      expect(harness.fixture.componentInstance['touchNotice']()).toContain('não chegou');
    });
  });
});
