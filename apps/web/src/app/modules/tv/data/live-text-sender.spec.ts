import { signal } from '@angular/core';
import { FullTextSender } from './live-text-sender';
import { TvFailure } from './tv-errors';

describe('FullTextSender', () => {
  it('sends the whole text through the store and returns what the store says', async () => {
    const failure: TvFailure = {
      kind: 'timeout',
      message: 'x',
      retryAfterSeconds: null,
      help: 'timeout',
    };
    const sendText = vi.fn<(text: string) => Promise<TvFailure | null>>();
    sendText.mockResolvedValueOnce(null).mockResolvedValueOnce(failure);
    const sender = new FullTextSender({ sendText, canSend: signal(true) });
    expect(await sender.send('batman')).toBeNull();
    expect(await sender.send('batman 2')).toBe(failure);
    expect(sendText.mock.calls.map((call) => call[0])).toEqual(['batman', 'batman 2']);
  });

  it('sends the empty text like any other: it is the request to erase everything', async () => {
    const sendText = vi.fn<(text: string) => Promise<TvFailure | null>>().mockResolvedValue(null);
    const sender = new FullTextSender({ sendText, canSend: signal(true) });
    expect(await sender.send('')).toBeNull();
    expect(sendText).toHaveBeenCalledWith('');
  });

  it('accepts 0 to 200 characters without control characters, and nothing else', () => {
    const sender = new FullTextSender({ sendText: vi.fn(), canSend: signal(true) });
    expect(sender.isValid('bat')).toBe(true);
    expect(sender.isValid('😀'.repeat(200))).toBe(true);
    expect(sender.isValid('')).toBe(true);
    expect(sender.isValid('a'.repeat(201))).toBe(false);
    expect(sender.isValid('linha\noutra')).toBe(false);
  });

  it('is ready while the remote can send', () => {
    const canSend = signal(false);
    const sender = new FullTextSender({ sendText: vi.fn(), canSend });
    expect(sender.ready()).toBe(false);
    canSend.set(true);
    expect(sender.ready()).toBe(true);
  });
});
