import { PC_CLIPBOARD_MAX } from './pc-types';
import { PENDING_PC_TEXT_KEY, takePendingPcText } from './pending-pc-text';

describe('takePendingPcText', () => {
  const valid = () => ({ accountId: 'a', text: 'texto', cut: false, timestamp: Date.now() });
  const store = (value: unknown) =>
    sessionStorage.setItem(PENDING_PC_TEXT_KEY, JSON.stringify(value));

  beforeEach(() => sessionStorage.clear());
  afterEach(() => sessionStorage.clear());

  it('gives the text once', () => {
    store(valid());
    expect(takePendingPcText('a')).toEqual({ text: 'texto', cut: false });
    expect(takePendingPcText('a')).toBeNull();
  });

  it.each([
    ['another account', { accountId: 'b' }],
    ['no account', { accountId: null }],
    ['an old record', { timestamp: Date.now() - 61 * 60 * 1000 }],
    ['no date', { timestamp: null }],
    ['a text over the limit', { text: 'a'.repeat(5001) }],
    ['an empty text', { text: '' }],
    ['something that is not text', { text: { a: 1 } }],
  ])('refuses and removes %s', (_case, change) => {
    store({ ...valid(), ...change });
    expect(takePendingPcText('a')).toBeNull();
    expect(sessionStorage.getItem(PENDING_PC_TEXT_KEY)).toBeNull();
  });

  it('refuses and removes a record that is not valid JSON', () => {
    sessionStorage.setItem(PENDING_PC_TEXT_KEY, '{');
    expect(takePendingPcText('a')).toBeNull();
    expect(sessionStorage.getItem(PENDING_PC_TEXT_KEY)).toBeNull();
  });

  it('gives nothing while the account is unknown', () => {
    store({ ...valid(), accountId: null });
    expect(takePendingPcText(null)).toBeNull();
  });

  it('gives nothing when no text is waiting', () => {
    expect(takePendingPcText('a')).toBeNull();
  });

  it.each([
    ['true', true, true],
    ['a value that is not a boolean', 'true', false],
    ['no value', undefined, false],
  ])('reads the cut mark from %s', (_case, cut, expected) => {
    store({ ...valid(), cut });
    expect(takePendingPcText('a')).toEqual({ text: 'texto', cut: expected });
  });

  it('accepts a text at the 5,000 character limit', () => {
    const text = 'a'.repeat(5000);
    expect(PC_CLIPBOARD_MAX).toBe(5000);
    store({ ...valid(), text });
    expect(takePendingPcText('a')).toEqual({ text, cut: false });
  });

  it.each([
    ['null', null],
    ['a number', 1],
    ['a string', 'texto'],
    ['a list', ['texto']],
    ['an empty object', {}],
  ])('refuses and removes a stored value that is %s', (_case, value) => {
    store(value);
    expect(takePendingPcText('a')).toBeNull();
    expect(sessionStorage.getItem(PENDING_PC_TEXT_KEY)).toBeNull();
  });

  it('removes the record of another account, so its owner cannot read it later', () => {
    store({ ...valid(), accountId: 'b' });
    expect(takePendingPcText('a')).toBeNull();
    expect(takePendingPcText('b')).toBeNull();
  });

  it('removes the record even while the account is unknown', () => {
    store(valid());
    expect(takePendingPcText(null)).toBeNull();
    expect(takePendingPcText('a')).toBeNull();
  });

  describe('one hour expiry', () => {
    const HOUR_MS = 60 * 60 * 1000;

    beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-01T12:00:00Z') }));
    afterEach(() => vi.useRealTimers());

    it.each([
      ['accepts', 'one millisecond before the limit', HOUR_MS - 1, { text: 'texto', cut: false }],
      ['accepts', 'exactly at the limit', HOUR_MS, { text: 'texto', cut: false }],
      ['refuses', 'one millisecond past the limit', HOUR_MS + 1, null],
    ])('%s a record %s', (_verb, _case, age, expected) => {
      store(valid());
      vi.setSystemTime(Date.now() + age);
      expect(takePendingPcText('a')).toEqual(expected);
      expect(sessionStorage.getItem(PENDING_PC_TEXT_KEY)).toBeNull();
    });
  });

  describe('blocked storage', () => {
    const blocked = () => {
      throw new DOMException('blocked', 'SecurityError');
    };

    afterEach(() => vi.restoreAllMocks());

    it('gives nothing when reading throws', () => {
      store(valid());
      const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
      expect(takePendingPcText('a')).toBeNull();
      expect(getItem).toHaveBeenCalledWith(PENDING_PC_TEXT_KEY);
    });

    it('gives nothing when removing throws, so the text is never given twice', () => {
      store(valid());
      const removeItem = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked);
      expect(takePendingPcText('a')).toBeNull();
      expect(removeItem).toHaveBeenCalledWith(PENDING_PC_TEXT_KEY);
    });

    it('gives nothing when access to the storage itself throws', () => {
      const access = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(blocked);
      expect(takePendingPcText('a')).toBeNull();
      expect(access).toHaveBeenCalled();
    });
  });
});
