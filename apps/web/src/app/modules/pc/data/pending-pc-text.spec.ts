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
});
