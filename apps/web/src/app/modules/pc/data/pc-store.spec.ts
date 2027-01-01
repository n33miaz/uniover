import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { type PcStatus } from '../../../core/modules/pc-availability';
import { status } from '../pc-test-kit';
import { CANCELLED } from './pc-failure';
import { PcPrefs, pcPrefsStorageKey } from './pc-prefs';
import { INPUT_TIMEOUT_MS } from './pc-store';
import { setup, signIn } from './pc-store-test-kit';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('PcStore phase', () => {
  it.each<[PcStatus | null, string, boolean]>([
    [null, 'loading', false],
    [status({ available: false, online: false }), 'unavailable', false],
    [status({ online: false }), 'offline', false],
    [status(), 'ready', true],
  ])('%j is %s', (current, phase, canSend) => {
    const { store } = setup(current);
    expect(store.phase()).toBe(phase);
    expect(store.canSend()).toBe(canSend);
  });

  it('follows the availability as it changes', () => {
    const { store, current } = setup(status({ online: false }));
    expect(store.phase()).toBe('offline');
    current.set(status());
    expect(store.phase()).toBe('ready');
  });
});

describe('PcStore capabilities', () => {
  it('has none until the agent declares them', () => {
    const { store } = setup(status());
    expect(store.capabilities()).toEqual([]);
    expect(store.supportsKeyV2()).toBe(false);
  });

  it('knows the agent understands pc.key.v2 once it declares it, and follows a change', () => {
    const { store, current } = setup(status());
    current.set(status({ capabilities: ['pc.key.v2'] }));
    expect(store.supportsKeyV2()).toBe(true);
    current.set(status({ capabilities: [] }));
    expect(store.supportsKeyV2()).toBe(false);
  });

  it('shows what fits the v1 to any PC, and the v2 keys only to one that declared it', () => {
    const old = setup(status());
    for (const key of ['ENTER', 'C', 'F5', 'PAGE_DOWN'] as const)
      expect(old.store.supportsKey(key)).toBe(true);
    for (const key of [
      'D0',
      'MINUS',
      'PRINT_SCREEN',
      'INSERT',
      'APPS',
      'WIN',
      'CAPS_LOCK',
    ] as const)
      expect(old.store.supportsKey(key)).toBe(false);
    expect(old.store.supportsKey('BACKSPACE', { repeat: 1 })).toBe(true);
    expect(old.store.supportsKey('BACKSPACE', { repeat: 2 })).toBe(false);
    expect(old.store.supportsKey('ALT', { action: 'DOWN' })).toBe(false);
    expect(old.store.supportsKey('C', { action: 'PRESS' })).toBe(true);

    TestBed.resetTestingModule();
    const current = setup(status({ capabilities: ['pc.key.v2'] }));
    expect(current.store.supportsKey('D0')).toBe(true);
    expect(current.store.supportsKey('BACKSPACE', { repeat: 30 })).toBe(true);
    expect(current.store.supportsKey('ALT', { action: 'DOWN' })).toBe(true);
  });
});

describe('PcStore text and click v2', () => {
  it('knows what the agent declared, and follows a change', () => {
    const { store, current } = setup(status());
    expect(store.supportsTextV2()).toBe(false);
    expect(store.supportsClickV2()).toBe(false);
    current.set(status({ capabilities: ['pc.text.v2'] }));
    expect(store.supportsTextV2()).toBe(true);
    expect(store.supportsClickV2()).toBe(false);
    current.set(status({ capabilities: ['pc.key.v2', 'pc.click.v2'] }));
    expect(store.supportsTextV2()).toBe(false);
    expect(store.supportsClickV2()).toBe(true);
  });

  it('an edit goes through the API in the queue, one request', async () => {
    const { store, api } = setup(status({ capabilities: ['pc.text.v2'] }));
    expect(await store.sendTextEdit({ erase: 3, text: 'olá', key: 'ENTER' })).toBeNull();
    expect(api.edit).toHaveBeenCalledExactlyOnceWith({ erase: 3, text: 'olá', key: 'ENTER' });
  });

  it('an edit keeps its place in the queue: it never passes ahead of the text before it', async () => {
    const { store, api } = setup(status({ capabilities: ['pc.text.v2'] }));
    const order: string[] = [];
    let release: () => void = () => undefined;
    api.text.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = () => {
            order.push('text');
            resolve();
          };
        }),
    );
    api.edit.mockImplementationOnce(() => {
      order.push('edit');
      return Promise.resolve();
    });
    const first = store.sendText('abc');
    const second = store.sendTextEdit({ erase: 1 });
    await flush();
    expect(order).toEqual([]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(['text', 'edit']);
  });

  it('a failed edit cancels what was waiting behind it, as any request of the queue', async () => {
    const { store, api } = setup(status({ capabilities: ['pc.text.v2'] }));
    api.edit.mockRejectedValueOnce(new HttpErrorResponse({ status: 502 }));
    const first = store.sendTextEdit({ erase: 2 });
    const second = store.sendTextEdit({ text: 'x' });
    expect((await first)?.kind).toBeDefined();
    expect(await second).toBe(CANCELLED);
    expect(api.edit).toHaveBeenCalledTimes(1);
  });

  it('a click with modifiers and gap reaches the API on a PC that declared pc.click.v2', async () => {
    const { store, api } = setup(status({ capabilities: ['pc.click.v2'] }));
    const options = { modifiers: ['CTRL'] as const, gapMs: 140 };
    expect(await store.click('LEFT', undefined, options)).toBeNull();
    expect(api.click).toHaveBeenCalledExactlyOnceWith('LEFT', undefined, options);
  });

  it('on a PC from before pc.click.v2 the click goes without them: nothing the agent would refuse', async () => {
    const { store, api } = setup(status({ capabilities: ['pc.key.v2'] }));
    expect(await store.click('LEFT', undefined, { modifiers: ['CTRL'], gapMs: 140 })).toBeNull();
    expect(api.click).toHaveBeenCalledExactlyOnceWith('LEFT', undefined);
  });

  it('a click with no options is exactly what it always was', async () => {
    const { store, api } = setup(status({ capabilities: ['pc.click.v2'] }));
    expect(await store.click('RIGHT')).toBeNull();
    expect(api.click).toHaveBeenCalledExactlyOnceWith('RIGHT', undefined);
  });
});

describe('PcStore commands', () => {
  it('sends text, keys, media, power and launches through the API and reports success as null', async () => {
    const { store, api } = setup();
    expect(await store.sendText('olá')).toBeNull();
    expect(await store.sendKey('C', ['CTRL'])).toBeNull();
    expect(await store.sendMedia('VOLUME_UP', 2)).toBeNull();
    expect(await store.power('SLEEP', true)).toBeNull();
    expect(await store.launch('notas')).toBeNull();
    expect(api.text).toHaveBeenCalledWith('olá');
    expect(api.key).toHaveBeenCalledWith('C', ['CTRL'], {});
    expect(api.media).toHaveBeenCalledWith('VOLUME_UP', 2);
    expect(api.power).toHaveBeenCalledWith('SLEEP', true);
    expect(api.launch).toHaveBeenCalledWith('notas');
  });

  it('starts a countdown handing back its id, and cancels only the countdown given', async () => {
    const { store, api } = setup();
    api.power.mockResolvedValueOnce('contagem-1');
    expect(await store.startCountdown('RESTART')).toEqual({
      failure: null,
      countdownId: 'contagem-1',
    });
    expect(api.power).toHaveBeenLastCalledWith('RESTART', true);
    expect(await store.power('CANCEL_SHUTDOWN', false, 'contagem-1')).toBeNull();
    expect(api.power).toHaveBeenLastCalledWith('CANCEL_SHUTDOWN', false, 'contagem-1');
  });

  it('hands the repeat and the action of a key to the API', async () => {
    const { store, api } = setup(status({ capabilities: ['pc.key.v2'] }));
    expect(await store.sendKey('BACKSPACE', [], { repeat: 12 })).toBeNull();
    expect(await store.sendKey('ALT', [], { action: 'DOWN' })).toBeNull();
    expect(api.key).toHaveBeenNthCalledWith(1, 'BACKSPACE', [], { repeat: 12 });
    expect(api.key).toHaveBeenNthCalledWith(2, 'ALT', [], { action: 'DOWN' });
  });

  it('still asks the API for a key the PC did not declare: the API decides, and refuses if it must', async () => {
    const { store, api } = setup();
    expect(store.supportsKey('BACKSPACE', { repeat: 12 })).toBe(false);
    expect(await store.sendKey('BACKSPACE', [], { repeat: 12 })).toBeNull();
    expect(api.key).toHaveBeenCalledTimes(1);
  });

  it('maps the refusal of an agent that is too old and re-reads what the PC declared', async () => {
    const { store, api, availability } = setup();
    api.key.mockRejectedValueOnce(
      new HttpErrorResponse({
        status: 409,
        error: { type: 'https://uniover.dev/problems/pc-key-unsupported', title: 'x' },
      }),
    );
    const failure = await store.sendKey('PRINT_SCREEN');
    expect(failure?.kind).toBe('key-unsupported');
    expect(store.notice()?.kind).toBe('key-unsupported');
    expect(availability.refresh).toHaveBeenCalledTimes(1);
  });

  it('sends nothing while the PC is not connected, and says why', async () => {
    const { store, api } = setup(status({ online: false }));
    expect((await store.sendKey('ENTER'))?.kind).toBe('offline');
    const { store: other, api: otherApi } = (() => {
      TestBed.resetTestingModule();
      return setup(status({ available: false, online: false }));
    })();
    expect((await other.sendText('x'))?.kind).toBe('unavailable');
    expect(api.key).not.toHaveBeenCalled();
    expect(otherApi.text).not.toHaveBeenCalled();
  });

  it('turns an API error into a short failure and re-reads the status when the PC went away', async () => {
    const { store, api, availability } = setup();
    api.key.mockRejectedValueOnce(new HttpErrorResponse({ status: 503 }));
    const failure = await store.sendKey('ENTER');
    expect(failure?.kind).toBe('offline');
    expect(store.notice()?.kind).toBe('offline');
    expect(availability.refresh).toHaveBeenCalledTimes(1);
  });

  it('a media request that never answers becomes a timeout, so whoever waits for it is not stuck forever', async () => {
    vi.useFakeTimers();
    try {
      const { store, api } = setup();
      api.media.mockImplementationOnce(() => new Promise<void>(() => undefined));
      let result: unknown = 'pending';
      void store.sendMedia('VOLUME_UP', 3).then((failure) => (result = failure));
      await vi.advanceTimersByTimeAsync(INPUT_TIMEOUT_MS - 1);
      expect(result).toBe('pending');
      await vi.advanceTimersByTimeAsync(2);
      expect((result as { kind: string }).kind).toBe('timeout');
      expect(store.notice()?.kind).toBe('timeout');
      // A fila de mídia não ficou presa: o pedido seguinte sai normalmente.
      expect(await store.sendMedia('MUTE')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not re-read the status for a failure that says nothing about the PC being away', async () => {
    const { store, api, availability } = setup();
    api.media.mockRejectedValueOnce(new HttpErrorResponse({ status: 429 }));
    expect((await store.sendMedia('MUTE'))?.kind).toBe('rate-limited');
    expect(availability.refresh).not.toHaveBeenCalled();
  });

  it('a text or key that never answers becomes a timeout, and the queue goes on without what was behind it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      const { store, api } = setup();
      api.text.mockImplementationOnce(() => new Promise<void>(() => undefined));
      const first = store.sendText('abc');
      const second = store.sendKey('ENTER');
      await vi.advanceTimersByTimeAsync(INPUT_TIMEOUT_MS + 1);
      expect((await first)?.kind).toBe('timeout');
      expect(await second).toBe(CANCELLED);
      expect(store.notice()?.kind).toBe('timeout');
      expect(api.key).not.toHaveBeenCalled();
      expect(await store.sendKey('TAB')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a second text only leaves after the first one settled, so they never swap on the way', async () => {
    const { store, api } = setup();
    let finishFirst: () => void = () => undefined;
    api.text.mockImplementationOnce(() => new Promise<void>((resolve) => (finishFirst = resolve)));
    const first = store.sendText('abc');
    const second = store.sendText('def');
    await flush();
    expect(api.text.mock.calls).toEqual([['abc']]);
    finishFirst();
    expect(await first).toBeNull();
    expect(await second).toBeNull();
    expect(api.text.mock.calls).toEqual([['abc'], ['def']]);
  });

  it('a key never overtakes the text before it (Enter after a text goes after it)', async () => {
    const { store, api } = setup();
    const order: string[] = [];
    let finishText: () => void = () => undefined;
    api.text.mockImplementationOnce(() => {
      order.push('text');
      return new Promise<void>((resolve) => (finishText = resolve));
    });
    api.key.mockImplementationOnce(() => {
      order.push('key');
      return Promise.resolve();
    });
    const text = store.sendText('senha');
    const key = store.sendKey('ENTER');
    await flush();
    expect(order).toEqual(['text']);
    finishText();
    await Promise.all([text, key]);
    expect(order).toEqual(['text', 'key']);
  });

  it('a failure cancels the texts and keys queued behind it, and the queue works again afterwards', async () => {
    const { store, api } = setup();
    let failFirst: (error: unknown) => void = () => undefined;
    api.text.mockImplementationOnce(() => new Promise<void>((_, reject) => (failFirst = reject)));
    const first = store.sendText('abc');
    const second = store.sendText('def');
    const third = store.sendKey('ENTER');
    await flush();
    failFirst(new HttpErrorResponse({ status: 503 }));
    expect((await first)?.kind).toBe('offline');
    expect(await second).toBe(CANCELLED);
    expect(await third).toBe(CANCELLED);
    expect(api.text.mock.calls).toEqual([['abc']]);
    expect(api.key).not.toHaveBeenCalled();

    // O que for pedido depois da falha já sai.
    expect(await store.sendText('ghi')).toBeNull();
    expect(api.text.mock.calls).toEqual([['abc'], ['ghi']]);
  });

  it('typed input is cancelled when the account changes while it waits', async () => {
    const { store, api } = setup();
    signIn('conta-a');
    TestBed.tick();
    let finishFirst: () => void = () => undefined;
    api.text.mockImplementationOnce(() => new Promise<void>((resolve) => (finishFirst = resolve)));
    const first = store.sendText('abc');
    const second = store.sendText('def');
    await flush();
    signIn('conta-b');
    TestBed.tick();
    finishFirst();
    await first;
    expect(await second).toBe(CANCELLED);
    expect(api.text.mock.calls).toEqual([['abc']]);
  });

  it('numbers each movement request with a growing sequence', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      const { store, api } = setup();
      api.pointer.mockImplementation((() => new Promise<void>(() => undefined)) as never);
      store.movePointer(10, 0, 16);
      await vi.advanceTimersByTimeAsync(40);
      store.movePointer(10, 0, 16);
      await vi.advanceTimersByTimeAsync(40);
      store.movePointer(10, 0, 16);
      await vi.advanceTimersByTimeAsync(40);
      const seqs = (api.pointer.mock.calls as unknown as number[][]).map((call) => call[4]);
      expect(seqs).toHaveLength(3);
      expect(seqs.every((seq) => typeof seq === 'number')).toBe(true);
      expect(seqs).toEqual([...seqs].sort((a, b) => (a ?? 0) - (b ?? 0)));
      expect(new Set(seqs).size).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drag holds the left button and the next call releases it', async () => {
    const { store, api } = setup();
    await store.toggleDrag();
    expect(store.dragging()).toBe(true);
    await store.toggleDrag();
    expect(store.dragging()).toBe(false);
    expect(api.click.mock.calls).toEqual([
      ['LEFT', 'DOWN'],
      ['LEFT', 'UP'],
    ]);
  });

  it('drag stays off when the button could not be pressed', async () => {
    const { store, api } = setup();
    api.click.mockRejectedValueOnce(new HttpErrorResponse({ status: 504 }));
    expect((await store.toggleDrag())?.kind).toBe('timeout');
    expect(store.dragging()).toBe(false);
  });
});

describe('PcStore pointer', () => {
  it('follows the Windows acceleration of the PC on the first gesture while the app choice was never made', async () => {
    const accountId = 'conta-windows-acelera';
    try {
      const { store, api } = setup(status({ mouse: { acceleration: true, speed: 10 } }));
      signIn(accountId);
      TestBed.tick();
      store.beginGesture();
      store.movePointer(10, 4, 16);
      await flush();
      expect(api.pointer.mock.calls[0].slice(0, 2)).toEqual([17, 6]);

      // A escolha explícita no app vence a do Windows.
      const prefs = TestBed.inject(PcPrefs);
      prefs.set({ acceleration: false });
      expect(prefs.pointerAcceleration()).toBe(false);
    } finally {
      localStorage.removeItem(pcPrefsStorageKey(accountId));
    }
  });

  // Guarda de regressão (a falha relatada pelo dono não foi reproduzida no app): a escolha salva vale já no primeiro gesto.
  it('aplica a aceleração salva no primeiro gesto sem alternar o ajuste', async () => {
    const accountId = 'conta-com-aceleracao';
    const key = pcPrefsStorageKey(accountId);
    localStorage.setItem(key, JSON.stringify({ sensitivity: 4, acceleration: true }));
    try {
      const { store, api } = setup();
      signIn(accountId);
      TestBed.tick();
      store.beginGesture();
      store.movePointer(10, 4, 16);
      await flush();
      expect(api.pointer).toHaveBeenCalledTimes(1);
      expect(api.pointer.mock.calls[0].slice(0, 2)).toEqual([17, 6]);
    } finally {
      localStorage.removeItem(key);
    }
  });

  it('turns a two-finger swipe into wheel units (down scrolls down)', async () => {
    const { store, api } = setup();
    store.scrollPointer(0, 40, 4_000);
    await flush();
    const [, , , scrollY] = api.pointer.mock.calls[0] as unknown as number[];
    expect(scrollY).toBeLessThanOrEqual(-120);
    expect(scrollY).toBeGreaterThan(-130);
  });

  it('sends nothing while the PC is not connected', async () => {
    const { store, api } = setup(status({ online: false }));
    store.movePointer(50, 50, 16);
    store.scrollPointer(0, 50);
    await flush();
    expect(api.pointer).not.toHaveBeenCalled();
  });

  it('shows the failure of a movement and clears it at the next success', async () => {
    const { store, api } = setup();
    api.pointer.mockRejectedValueOnce(new HttpErrorResponse({ status: 429 }));
    store.movePointer(5, 5, 16);
    await flush();
    expect(store.notice()?.kind).toBe('rate-limited');
    await new Promise((resolve) => setTimeout(resolve, 40));
    store.movePointer(5, 5, 16);
    await flush();
    expect(store.notice()).toBeNull();
  });
});

describe('PcStore failure notice after a command', () => {
  const failed = (type: string) =>
    new HttpErrorResponse({
      status: 403,
      error: { type: `https://uniover.dev/problems/${type}`, title: 'x' },
    });

  it('a media command that works clears the failure of the previous one', async () => {
    const { store, api } = setup();
    api.media.mockRejectedValueOnce(new HttpErrorResponse({ status: 504 }));
    await store.sendMedia('NEXT');
    expect(store.notice()?.kind).toBe('timeout');
    expect(await store.sendMedia('NEXT')).toBeNull();
    expect(store.notice()).toBeNull();
  });

  it('a key that works clears the failure of another command', async () => {
    const { store, api } = setup();
    api.click.mockRejectedValueOnce(new HttpErrorResponse({ status: 504 }));
    await store.click('LEFT');
    expect(store.notice()?.kind).toBe('timeout');
    await store.sendKey('ENTER');
    expect(store.notice()).toBeNull();
  });

  it('a command that works keeps the notice of a device waiting for approval', async () => {
    for (const type of ['pc-device-pending', 'pc-device-unknown']) {
      TestBed.resetTestingModule();
      const { store, api } = setup();
      api.click.mockRejectedValueOnce(failed(type));
      await store.click('LEFT');
      const notice = store.notice();
      expect(notice).not.toBeNull();
      await store.sendMedia('NEXT');
      expect(store.notice()).toBe(notice);
    }
  });

  it('a command that left before the failure does not clear it', async () => {
    const { store, api } = setup();
    let finish!: () => void;
    api.media.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
    const older = store.sendMedia('NEXT');
    api.click.mockRejectedValueOnce(new HttpErrorResponse({ status: 504 }));
    await store.click('LEFT');
    finish();
    await older;
    expect(store.notice()?.kind).toBe('timeout');
  });
});
