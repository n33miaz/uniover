import {
  TAIL,
  calls,
  finish,
  sentTexts,
  sync,
  type,
  useLiveTextSync,
  wait,
} from './live-text-test-kit';

describe('LiveTextSync', () => {
  useLiveTextSync();

  describe('empty text', () => {
    it('sends the empty text when the field is erased down to nothing', async () => {
      type('abc');
      await finish();
      await wait(TAIL);
      type('');
      expect(sentTexts()).toEqual(['abc', '']);
      await finish();
      expect(sync.status()).toBe('sent');
    });

    it('erasing letter by letter ends with the empty text, in few requests, the last one empty', async () => {
      type('abc');
      await finish();
      await wait(TAIL);
      type('ab');
      type('a');
      type('');
      expect(sentTexts()).toEqual(['abc', 'ab']);
      await finish();
      await wait(TAIL);
      expect(sentTexts()).toEqual(['abc', 'ab', '']);
    });

    it('sends nothing when the panel opens and closes without typing', () => {
      sync.flush();
      type('');
      sync.flush();
      expect(calls).toHaveLength(0);
    });

    it('does not send empty again when the TV already has nothing', async () => {
      type('a');
      await finish();
      await wait(TAIL);
      type('');
      await finish();
      await wait(TAIL);
      type('');
      sync.flush();
      expect(sentTexts()).toEqual(['a', '']);
    });

    it('"Limpar" (empty plus flush) goes out at once, before the tail ends', async () => {
      type('abc');
      await finish();
      type('');
      sync.flush();
      expect(sentTexts()).toEqual(['abc', '']);
    });

    it('"Limpar" while a request is in flight sends the empty text right after it', async () => {
      type('abc');
      expect(sentTexts()).toEqual(['abc']);
      type('');
      sync.flush();
      expect(sentTexts()).toEqual(['abc']);
      await finish();
      expect(sentTexts()).toEqual(['abc', '']);
      await finish();
      expect(sync.status()).toBe('sent');
    });

    it('typing the same text again after "Limpar" sends it again', async () => {
      type('abc');
      await finish();
      type('');
      sync.flush();
      await finish();
      await wait(TAIL);
      type('abc');
      expect(sentTexts()).toEqual(['abc', '', 'abc']);
    });
  });

  describe('invalid text', () => {
    it('never sends control characters or more than 200 characters', async () => {
      type('batman');
      await finish();
      await wait(TAIL);
      type('a\nb');
      await wait(1000);
      type('a'.repeat(201));
      await wait(1000);
      expect(sentTexts()).toEqual(['batman']);
    });

    it('stops a pending send when the text becomes invalid before the tail ends', async () => {
      type('a');
      await finish();
      type('ab');
      type('a'.repeat(201));
      await wait(1000);
      expect(sentTexts()).toEqual(['a']);
    });

    it('does not stay on "sending" when the field goes over 200 characters during the request', async () => {
      type('abc');
      expect(sync.status()).toBe('sending');
      type('a'.repeat(201));
      await finish();
      expect(sync.status()).toBe('idle');
      await wait(2000);
      expect(sentTexts()).toEqual(['abc']);
    });
  });
});
