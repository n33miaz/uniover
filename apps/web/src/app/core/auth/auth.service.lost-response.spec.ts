import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { networkProblem } from './api-problem';
import { AuthApi } from './auth-api';
import { Blank, problem, setupAuthService, tokens } from './auth.service.harness';
import { DEVICE_KEYS, WebCryptoDeviceKeys } from './device-keys';
import { REFRESH_MARKER } from './refresh-marker';
import { StepUpService } from './step-up/step-up.service';

describe('AuthService', () => {
  const { api, stepUp, deviceKeys, marker, page, service } = setupAuthService();

  describe('a refresh whose response was lost (the iPhone suspends the page mid-renewal)', () => {
    const CHALLENGE = { challenge: 'id1.nonce1', familyId: 'f'.repeat(32), expiresIn: 120 };
    const MESSAGE = `uniover-refresh-recovery|v1|${'f'.repeat(32)}|id1|nonce1`;

    beforeEach(() => {
      deviceKeys.hasKey.mockResolvedValue(true);
      deviceKeys.sign.mockResolvedValue('assinatura');
    });

    /** O refresh que se perde: o servidor girou, a resposta não voltou. */
    async function loseTheResponse(): Promise<void> {
      api.refresh.mockRejectedValueOnce(networkProblem());
      await service().init();
      expect(service().status()).toBe('pending');
      expect(page.marked).toBe(true);
      expect(api.refresh).toHaveBeenCalledTimes(1);
    }

    it('does not touch the server again before the 3 s tolerance, then recovers once: challenge, signature, refresh with the proof', async () => {
      await loseTheResponse();
      api.refreshChallenge.mockResolvedValue(CHALLENGE);
      api.refresh.mockResolvedValue(tokens('jwt-recovered'));

      await vi.advanceTimersByTimeAsync(5_999);
      expect(api.refreshChallenge).not.toHaveBeenCalled();
      expect(api.refresh).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);

      expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
      expect(deviceKeys.sign).toHaveBeenCalledWith(MESSAGE);
      expect(api.refresh).toHaveBeenCalledTimes(2);
      expect(api.refresh).toHaveBeenLastCalledWith({
        challenge: 'id1.nonce1',
        proof: 'assinatura',
      });
      expect(service().status()).toBe('authenticated');
      expect(page.marked).toBe(false);
    });

    it('never sends the old cookie as a plain refresh again: later attempts also go through the challenge', async () => {
      await loseTheResponse();
      api.refreshChallenge.mockRejectedValue(networkProblem());

      // A repetição rápida (6 s) e depois o intervalo do estado "a confirmar" (30 s): ambas só pedem o desafio.
      await vi.advanceTimersByTimeAsync(6_000);
      expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(api.refreshChallenge.mock.calls.length).toBeGreaterThanOrEqual(2);

      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(page.marked).toBe(true);
      expect(service().status()).toBe('pending');
    });

    it('does not loop: a failing recovery makes one attempt per scheduled retry', async () => {
      await loseTheResponse();
      api.refreshChallenge.mockRejectedValue(networkProblem());

      await vi.advanceTimersByTimeAsync(6_000);
      expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
      // The pauses grow with each failure, up to the ceiling.
      for (const [index, pause] of [2_000, 4_000, 8_000, 15_000, 15_000].entries()) {
        await vi.advanceTimersByTimeAsync(pause - 1);
        expect(api.refreshChallenge).toHaveBeenCalledTimes(index + 1);
        await vi.advanceTimersByTimeAsync(1);
        expect(api.refreshChallenge).toHaveBeenCalledTimes(index + 2);
      }
    });

    it('a page the browser discarded and reloaded still recovers: the mark survives the reload', async () => {
      await loseTheResponse();
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideRouter([{ path: 'entrar', component: Blank }]),
          { provide: AuthApi, useValue: api },
          { provide: StepUpService, useValue: stepUp },
          { provide: DEVICE_KEYS, useValue: deviceKeys },
          { provide: REFRESH_MARKER, useValue: marker },
        ],
      });
      api.refresh.mockClear();
      api.refreshChallenge.mockResolvedValue(CHALLENGE);
      api.refresh.mockResolvedValue(tokens('jwt-recovered'));

      await service().init();

      expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(api.refresh).toHaveBeenCalledWith({ challenge: 'id1.nonce1', proof: 'assinatura' });
      expect(service().status()).toBe('authenticated');
    });

    it('when the server says the token never rotated, a plain refresh is enough', async () => {
      await loseTheResponse();
      api.refreshChallenge.mockResolvedValue({ challenge: null, familyId: null, expiresIn: 0 });
      api.refresh.mockResolvedValue(tokens('jwt-1'));

      await vi.advanceTimersByTimeAsync(6_000);

      expect(deviceKeys.sign).not.toHaveBeenCalled();
      expect(api.refresh).toHaveBeenCalledTimes(2);
      expect(api.refresh).toHaveBeenLastCalledWith();
      expect(service().status()).toBe('authenticated');
      expect(page.marked).toBe(false);
    });

    it('a 401 on the challenge ends the session and clears the mark', async () => {
      await loseTheResponse();
      api.refreshChallenge.mockRejectedValue(problem(401));

      await vi.advanceTimersByTimeAsync(6_000);

      expect(service().status()).toBe('anonymous');
      expect(page.marked).toBe(false);
    });

    it('a 401 on the proof ends the session and clears the mark (no retry)', async () => {
      await loseTheResponse();
      api.refreshChallenge.mockResolvedValue(CHALLENGE);
      api.refresh.mockRejectedValue(problem(401));

      await vi.advanceTimersByTimeAsync(6_000);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(service().status()).toBe('anonymous');
      expect(page.marked).toBe(false);
      expect(api.refresh).toHaveBeenCalledTimes(2);
      expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
    });

    it('a 409 on the recovery keeps the mark and leaves the retry to the pending schedule', async () => {
      await loseTheResponse();
      api.refreshChallenge.mockRejectedValue(problem(409, 'refresh-conflict'));

      await vi.advanceTimersByTimeAsync(6_000);

      expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(page.marked).toBe(true);
      expect(service().status()).toBe('pending');
    });

    it('without a key on the device there is no recovery: the strict plain refresh is the only way', async () => {
      deviceKeys.hasKey.mockResolvedValue(false);
      await loseTheResponse();
      api.refresh.mockResolvedValue(tokens('jwt-1'));

      await vi.advanceTimersByTimeAsync(6_000);

      expect(api.refreshChallenge).not.toHaveBeenCalled();
      expect(api.refresh).toHaveBeenCalledTimes(2);
      expect(service().status()).toBe('authenticated');
      expect(page.marked).toBe(false);
    });

    it('when it cannot sign, it asks for a plain refresh instead of sending a proof it does not have', async () => {
      await loseTheResponse();
      deviceKeys.sign.mockResolvedValue(null);
      api.refreshChallenge.mockResolvedValue(CHALLENGE);
      api.refresh.mockRejectedValue(problem(401));

      await vi.advanceTimersByTimeAsync(6_000);

      expect(api.refresh).toHaveBeenLastCalledWith(undefined);
    });

    it('when the key store fails on resume it keeps the session and never replays the cookie; the next attempt recovers', async () => {
      await loseTheResponse();
      const lost = () => Promise.reject(new Error('Connection to Indexed Database server lost'));
      const broken = new WebCryptoDeviceKeys({ read: lost, write: lost });
      deviceKeys.hasKey.mockImplementation(() => broken.hasKey());
      deviceKeys.sign.mockImplementation((message: string) => broken.sign(message));
      api.refreshChallenge.mockResolvedValue(CHALLENGE);

      await vi.advanceTimersByTimeAsync(6_000);

      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(page.marked).toBe(true);
      expect(service().status()).toBe('pending');

      deviceKeys.hasKey.mockResolvedValue(true);
      deviceKeys.sign.mockResolvedValue('assinatura');
      api.refresh.mockResolvedValue(tokens('jwt-recovered'));
      await vi.advanceTimersByTimeAsync(30_000);

      expect(api.refresh).toHaveBeenLastCalledWith({
        challenge: 'id1.nonce1',
        proof: 'assinatura',
      });
      expect(service().status()).toBe('authenticated');
    });

    it('when the key store fails but the token never rotated, a plain refresh is still enough', async () => {
      await loseTheResponse();
      deviceKeys.hasKey.mockRejectedValue(new Error('no store'));
      api.refreshChallenge.mockResolvedValue({ challenge: null, familyId: null, expiresIn: 0 });
      api.refresh.mockResolvedValue(tokens('jwt-1'));

      await vi.advanceTimersByTimeAsync(6_000);

      expect(service().status()).toBe('authenticated');
    });

    it('a challenge that expired while the page was suspended is asked again at once, and only once', async () => {
      await loseTheResponse();
      api.refreshChallenge.mockResolvedValueOnce(CHALLENGE);
      api.refreshChallenge.mockResolvedValue({ ...CHALLENGE, challenge: 'id2.nonce2' });
      api.refresh.mockRejectedValueOnce(problem(409, 'refresh-conflict'));
      api.refresh.mockResolvedValueOnce(tokens('jwt-recovered', 10_000));

      await vi.advanceTimersByTimeAsync(6_000);

      expect(api.refresh).toHaveBeenLastCalledWith({
        challenge: 'id2.nonce2',
        proof: 'assinatura',
      });
      expect(service().status()).toBe('authenticated');

      page.marked = true;
      api.refreshChallenge.mockClear();
      api.refresh.mockRejectedValue(problem(409, 'refresh-conflict'));
      expect(await service().renew()).toBe('unavailable');
      expect(api.refreshChallenge).toHaveBeenCalledTimes(2);
    });

    it('a page suspended between a 409 and its retry asks before showing the cookie again', async () => {
      api.refresh.mockRejectedValueOnce(problem(409, 'refresh-conflict'));
      api.refreshChallenge.mockResolvedValue(CHALLENGE);
      api.refresh.mockResolvedValue(tokens('jwt-recovered'));

      const done = service().init();
      await vi.advanceTimersByTimeAsync(250);
      await done;

      expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
      expect(api.refresh).toHaveBeenLastCalledWith({
        challenge: 'id1.nonce1',
        proof: 'assinatura',
      });
      expect(service().status()).toBe('authenticated');
    });

    it('concurrent renewals during the recovery share one challenge', async () => {
      await loseTheResponse();
      api.refreshChallenge.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return CHALLENGE;
      });
      api.refresh.mockResolvedValue(tokens('jwt-recovered'));

      const a = service().renew();
      const b = service().renew();
      await vi.advanceTimersByTimeAsync(200);

      expect(await a).toBe('renewed');
      expect(await b).toBe('renewed');
      expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
    });

    it('a plain refresh that works leaves no mark behind, and sign-in and sign-out clear a stale one', async () => {
      api.refresh.mockResolvedValue(tokens('jwt-1'));
      await service().init();
      expect(page.marked).toBe(false);

      page.marked = true;
      await service().signInWithTokens(tokens('jwt-2'));
      expect(page.marked).toBe(false);

      page.marked = true;
      await service().logout();
      expect(page.marked).toBe(false);
    });

    it('a server error (5xx) also keeps the mark: the rotation may have happened before the failure', async () => {
      api.refresh.mockRejectedValueOnce(problem(503));
      await service().init();

      expect(page.marked).toBe(true);
      expect(service().status()).toBe('pending');
    });

    it('a rate limit (429) keeps the mark too, and the next attempt asks for a challenge, not a replay of the cookie', async () => {
      api.refresh.mockRejectedValueOnce(problem(429, 'rate-limited'));
      await service().init();
      api.refreshChallenge.mockResolvedValue({ challenge: null, familyId: null, expiresIn: 0 });
      api.refresh.mockResolvedValue(tokens('jwt-1'));

      await vi.advanceTimersByTimeAsync(30_000);

      expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
      expect(service().status()).toBe('authenticated');
    });
  });
});
