import { TvFailure } from './tv-errors';
import {
  MAX_REQUESTS,
  TAIL,
  WINDOW,
  calls,
  failure,
  finish,
  make,
  pending,
  sentTexts,
  sync,
  type,
  useLiveTextSync,
  wait,
} from './live-text-test-kit';

describe('LiveTextSync', () => {
  useLiveTextSync();

  describe('flush', () => {
    it('sends the pending text now, without waiting for the tail', async () => {
      type('a');
      await finish();
      type('ab');
      expect(sentTexts()).toEqual(['a']);
      sync.flush();
      expect(sentTexts()).toEqual(['a', 'ab']);
    });

    it('keeps the one-in-flight rule', async () => {
      type('abc');
      sync.flush();
      expect(sentTexts()).toEqual(['abc']);
      type('abcd');
      sync.flush();
      expect(sentTexts()).toEqual(['abc']);
      await finish();
      expect(sentTexts()).toEqual(['abc', 'abcd']);
    });

    it('still waits for the Retry-After', async () => {
      type('a');
      await finish(failure('rate-limited', 3));
      type('ab');
      sync.flush();
      expect(sentTexts()).toEqual(['a']);
      await wait(3_000);
      expect(sentTexts()).toEqual(['a', 'ab']);
    });

    it('with nothing new, or only the empty text, sends nothing', async () => {
      sync.flush();
      type('abc');
      await finish();
      sync.flush();
      expect(sentTexts()).toEqual(['abc']);
    });
  });

  describe('request budget', () => {
    it('never starts more than the budget inside the sliding window', async () => {
      const small = make({ maxRequests: 3, windowMs: 1_000 });
      const typeSmall = (text: string) => small.change(text);
      const answer = async () => {
        calls[calls.length - 1].resolve(null);
        await wait(0);
      };
      // Uma letra a cada 150 ms, resposta na hora: sem o freio sairia um envio por letra.
      typeSmall('a');
      await answer();
      for (const text of ['ab', 'abc', 'abcd', 'abcde', 'abcdef']) {
        await wait(150);
        typeSmall(text);
        await answer();
      }
      // 3 envios cabem na janela de 1 s; os outros esperam.
      expect(calls.map((c) => c.at - calls[0].at)).toEqual([0, 150, 300]);
      await wait(1_000);
      expect(calls.at(-1)?.text).toBe('abcdef');
    });

    it('keeps text under 300 per minute, and under the budget in every window, typing nonstop with instant answers', async () => {
      const stamps: number[] = [];
      const fast = make({
        sender: {
          ...pending(),
          send: () => {
            stamps.push(Date.now());
            return Promise.resolve<TvFailure | null>(null);
          },
        },
      });
      // Pior caso: uma letra nova a cada 20 ms, durante 70 s, com a TV respondendo na hora.
      let text = '';
      const total = 70_000;
      for (let t = 0; t < total; t += 20) {
        text = text.length >= 190 ? 'a' : text + 'a';
        fast.change(text);
        await wait(20);
      }
      await wait(WINDOW);
      let worstWindow = 0;
      let worstMinute = 0;
      for (const [index, start] of stamps.entries()) {
        const inWindow = stamps.filter((at, i) => i >= index && at < start + WINDOW).length;
        const inMinute = stamps.filter((at, i) => i >= index && at < start + 60_000).length;
        worstWindow = Math.max(worstWindow, inWindow);
        worstMinute = Math.max(worstMinute, inMinute);
      }
      expect(worstWindow).toBeLessThanOrEqual(MAX_REQUESTS);
      expect(worstMinute).toBeLessThanOrEqual(240);
      // O freio só aperta depois da rajada: nos 70 s saem quase 4 por segundo, não um punhado.
      expect(stamps.length).toBeGreaterThan(250);
    });
  });

  describe('status', () => {
    it('typing again after "sent" drops the status back to idle', async () => {
      type('abc');
      await finish();
      expect(sync.status()).toBe('sent');
      type('abcd');
      expect(sync.status()).toBe('idle');
    });

    it('goes back to "sending" by itself when the changed text still has to be sent', async () => {
      type('a');
      type('ab');
      await finish();
      expect(sync.status()).toBe('idle');
      await wait(TAIL);
      expect(sync.status()).toBe('sending');
    });
  });
});
