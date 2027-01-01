import { TvFailure } from './tv-errors';
import {
  calls,
  failure,
  finish,
  sentTexts,
  setReady,
  sync,
  type,
  useLiveTextSync,
  wait,
} from './live-text-test-kit';

describe('LiveTextSync', () => {
  useLiveTextSync();

  describe('it arrives by itself', () => {
    /** Quanto demorou cada nova tentativa, com todas falhando na hora. */
    const waits = async (count: number, result: TvFailure) => {
      const seen: number[] = [];
      for (let i = 0; i < count; i++) {
        const from = Date.now();
        const before = calls.length;
        await finish(result);
        await wait(10_000);
        if (calls.length === before) break;
        seen.push(calls[before].at - from);
      }
      return seen;
    };

    it.each([
      ['text_field_closed', failure('command-failed', null, 'text_field_closed')],
      ['a timeout', failure('timeout')],
      ['no network', failure('network')],
      ['the PC away', failure('agent-offline')],
    ])('tries the latest text again after %s, waiting longer each time', async (_name, result) => {
      type('bat');
      expect(await waits(6, result)).toEqual([1_000, 2_000, 4_000, 5_000, 5_000, 5_000]);
      expect(new Set(sentTexts())).toEqual(new Set(['bat']));
      await finish();
      expect(sync.status()).toBe('sent');
      const total = calls.length;
      await wait(60_000);
      expect(calls).toHaveLength(total);
    });

    it('starts the waits over after a text that arrived', async () => {
      type('bat');
      await waits(3, failure('timeout'));
      await finish();
      type('batm');
      expect(await waits(1, failure('timeout'))).toEqual([1_000]);
    });

    it.each([
      ['no permission', failure('forbidden')],
      ['no session', failure('session')],
      ['a TV without the function', failure('command-failed', null, 'unsupported')],
      ['a letter the TV refuses', failure('command-failed', null, 'text_key_unsupported')],
    ])('does not insist after %s, not even when the way is back', async (_name, result) => {
      type('bat');
      expect(await waits(1, result)).toEqual([]);
      sync.resume();
      sync.stop();
      expect(sentTexts()).toEqual(['bat']);
      expect(sync.status()).toBe('error');
    });

    it('while the TV waits for a permission it does not insist, and sends when the way is back', async () => {
      type('bat');
      expect(await waits(1, failure('adb-permission'))).toEqual([]);
      sync.resume();
      expect(sentTexts()).toEqual(['bat', 'bat']);
    });

    it('holds the text while there is no way to send, and sends it at once on resume', async () => {
      setReady(false);
      type('b');
      type('bat');
      await wait(60_000);
      expect(calls).toHaveLength(0);
      expect(sync.hasPending()).toBe(true);
      setReady(true);
      sync.resume();
      expect(sentTexts()).toEqual(['bat']);
    });

    it('respects the Retry-After in the tries and on resume', async () => {
      type('bat');
      await finish(failure('rate-limited', 7));
      sync.resume();
      await wait(6_999);
      expect(sentTexts()).toEqual(['bat']);
      await wait(1);
      expect(sentTexts()).toEqual(['bat', 'bat']);
    });

    it('sends what is missing once when it stops, and never insists after that', async () => {
      type('a');
      await finish();
      type('ab');
      sync.stop();
      expect(sentTexts()).toEqual(['a', 'ab']);
      await finish(failure('timeout'));
      await wait(60_000);
      expect(sentTexts()).toEqual(['a', 'ab']);
    });
  });
});
