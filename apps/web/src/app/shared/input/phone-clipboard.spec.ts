import { canReadPhoneText, readPhoneText } from './phone-clipboard';

const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

function setClipboard(clipboard: { readText?: Clipboard['readText'] } | undefined): void {
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
}

describe('phone clipboard', () => {
  afterEach(() => {
    if (originalClipboardDescriptor) {
      Object.defineProperty(navigator, 'clipboard', originalClipboardDescriptor);
    } else {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('can read text when the clipboard exposes readText', () => {
    setClipboard({ readText: vi.fn<() => Promise<string>>() });

    expect(canReadPhoneText()).toBe(true);
  });

  it('cannot read text when the clipboard is missing or has no readText function', () => {
    setClipboard(undefined);
    expect(canReadPhoneText()).toBe(false);

    setClipboard({});
    expect(canReadPhoneText()).toBe(false);
  });

  it('resolves with the clipboard text', async () => {
    setClipboard({ readText: vi.fn<() => Promise<string>>().mockResolvedValue('pasted text') });

    await expect(readPhoneText()).resolves.toBe('pasted text');
  });

  it('returns null when reading is rejected', async () => {
    setClipboard({
      readText: vi.fn<() => Promise<string>>().mockRejectedValue(new Error('denied')),
    });

    await expect(readPhoneText()).resolves.toBeNull();
  });

  it('returns null when the clipboard is unavailable', async () => {
    setClipboard(undefined);

    await expect(readPhoneText()).resolves.toBeNull();
  });
});
