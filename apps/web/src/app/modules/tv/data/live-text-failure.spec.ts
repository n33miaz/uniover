import {
  RETRY,
  TAIL,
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

  describe('failure', () => {
    it('keeps the text and tries again on the next change after a failure, before the next try', async () => {
      type('bat');
      await finish(failure('network'));
      expect(sync.status()).toBe('error');
      expect(sync.failure()?.kind).toBe('network');
      await wait(TAIL);
      type('batm');
      expect(sentTexts()).toEqual(['bat', 'batm']);
      await finish();
      expect(sync.status()).toBe('sent');
      expect(sync.failure()).toBeNull();
    });

    it.each(['timeout', 'network', 'unknown', 'command-failed'] as const)(
      'Limpar after a %s failure still sends the empty text',
      async (kind) => {
        type('abc');
        await finish(failure(kind));
        type('');
        sync.flush();
        expect(sentTexts()).toEqual(['abc', '']);
      },
    );

    it('sends the confirmed text again after an uncertain failure of a newer one', async () => {
      type('bat');
      await finish();
      await wait(TAIL);
      type('batx');
      await finish(failure('timeout'));
      await wait(TAIL);
      type('bat');
      expect(sentTexts()).toEqual(['bat', 'batx', 'bat']);
    });

    it('sends nothing for the confirmed text after a refusal of a newer one', async () => {
      type('bat');
      await finish();
      await wait(TAIL);
      type('batx');
      await finish(failure('rate-limited'));
      await wait(TAIL);
      type('bat');
      sync.flush();
      await wait(60_000);
      expect(sentTexts()).toEqual(['bat', 'batx']);
    });

    it('sends the same text again after a failure if the next change comes back to it', async () => {
      type('bat');
      await finish(failure('timeout'));
      await wait(TAIL);
      type('batx');
      await finish();
      await wait(TAIL);
      type('bat');
      expect(sentTexts()).toEqual(['bat', 'batx', 'bat']);
    });

    it('sends a queued text right after a failure, and then waits as after any other', async () => {
      type('a');
      type('ab');
      await finish(failure('network'));
      await wait(TAIL);
      expect(sentTexts()).toEqual(['a', 'ab']);
      await finish(failure('network'));
      // A segunda falha seguida: a espera já é a segunda.
      await wait(RETRY[1] - 1);
      expect(sentTexts()).toEqual(['a', 'ab']);
      await wait(1);
      expect(sentTexts()).toEqual(['a', 'ab', 'ab']);
    });

    it('retries a queued text after a failure and succeeds on recovery, preserving the text', async () => {
      type('a');
      type('ab');
      await finish(failure('network'));
      await wait(TAIL);
      // Queued text 'ab' is dispatched; transport recovers and it succeeds.
      await finish();
      expect(sentTexts()).toEqual(['a', 'ab']);
      expect(sync.status()).toBe('sent');
      expect(sync.failure()).toBeNull();
      expect(sync.hasPending()).toBe(false);
    });

    it('waits for the Retry-After after a rate limit, even for a change that would go at once', async () => {
      type('bat');
      await finish(failure('rate-limited', 7));
      await wait(TAIL * 10);
      type('batm');
      expect(sentTexts()).toEqual(['bat']);
      // 7 s depois da falha (1 s já passou): só então sai.
      await wait(5_000);
      expect(sentTexts()).toEqual(['bat']);
      await wait(999);
      expect(sentTexts()).toEqual(['bat']);
      await wait(1);
      expect(sentTexts()).toEqual(['bat', 'batm']);
    });

    it('a value queued behind a rate-limited request is also held by the Retry-After', async () => {
      type('a');
      type('ab');
      await finish(failure('rate-limited', 5));
      expect(sentTexts()).toEqual(['a']);
      await wait(4_999);
      expect(sentTexts()).toEqual(['a']);
      await wait(1);
      expect(sentTexts()).toEqual(['a', 'ab']);
    });

    it('turns an unexpected throw into an error status instead of an unhandled rejection', async () => {
      const throwing = make({
        sender: { ...pending(), send: () => Promise.reject(new Error('boom')) },
      });
      throwing.change('abc');
      await wait(0);
      expect(throwing.status()).toBe('error');
    });
  });

  describe('text_unconfirmed', () => {
    it('counts as delivered, without the confirmed status, without failure and without a new try', async () => {
      type('bat');
      await finish(failure('command-failed', null, 'text_unconfirmed'));
      expect(sync.status()).toBe('unconfirmed');
      expect(sync.failure()).toBeNull();
      expect(sync.hasPending()).toBe(false);
      sync.flush();
      await wait(60_000);
      expect(sentTexts()).toEqual(['bat']);
      type('batm');
      expect(sync.status()).toBe('sending');
      expect(sentTexts()).toEqual(['bat', 'batm']);
    });
  });
});
