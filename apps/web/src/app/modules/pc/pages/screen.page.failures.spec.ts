import { HttpErrorResponse } from '@angular/common/http';
import { safeCode } from '../../../core/telemetry/telemetry-sanitize';
import {
  MONITOR,
  flush,
  jpegFrame,
  restoreScreenStubs,
  setup,
  stubScreenImage,
} from './screen-page-test-kit';

describe('Tela do PC (página)', () => {
  let drawImage: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    drawImage = stubScreenImage();
  });
  afterEach(restoreScreenStubs);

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
