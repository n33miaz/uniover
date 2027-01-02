import { TestBed } from '@angular/core/testing';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { SessionState } from '../../../core/session/session-state';
import { FakePcStore, createFakePcStore, status } from '../pc-test-kit';
import { PcArmed } from './pc-armed';
import { PcInput } from './pc-input';
import { PcStore } from './pc-store';
import { PC_CLIPBOARD_CAPABILITY, PC_KEY_V2_CAPABILITY } from './pc-types';

describe('PcInput', () => {
  let store: FakePcStore;
  let input: PcInput;

  const flush = async () => {
    for (let round = 0; round < 8; round++) await Promise.resolve();
  };
  const signIn = (id: string) =>
    TestBed.inject(SessionState).setUser({
      id,
      email: `${id}@exemplo.com`,
      displayName: id,
      role: 'owner',
    });

  beforeEach(() => {
    store = createFakePcStore();
    TestBed.configureTestingModule({ providers: [{ provide: PcStore, useValue: store }] });
    signIn('ana');
    input = TestBed.inject(PcInput);
    TestBed.tick();
  });

  it('keys and typed text from any screen go through one line, in the order they were asked', async () => {
    let answer!: () => void;
    store.sendText.mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve(null))),
    );
    input.edit({ erase: 0, insert: 'oi' });
    input.press('ENTER');
    input.sendKey('TAB');
    expect(store.sendKey).not.toHaveBeenCalled();
    answer();
    await flush();
    expect(store.sendKey.mock.calls).toEqual([
      ['ENTER', []],
      ['TAB', []],
    ]);
  });

  it('press spends the armed keys and sendKey does not (the caller already spent them)', async () => {
    const armed = TestBed.inject(PcArmed);
    armed.toggle('CTRL');
    input.press('A');
    expect(store.sendKey).toHaveBeenLastCalledWith('A', ['CTRL']);
    expect(armed.has('CTRL')).toBe(false);
    await flush();
    armed.toggle('ALT');
    input.sendKey('B', ['SHIFT']);
    expect(store.sendKey).toHaveBeenLastCalledWith('B', ['SHIFT']);
    expect(armed.has('ALT')).toBe(true);
  });

  it('plain sends the key with its own modifiers only and leaves the armed keys alone', async () => {
    const armed = TestBed.inject(PcArmed);
    armed.toggle('CTRL');
    expect(input.plain('J')).toBe(true);
    await flush();
    expect(store.sendKey).toHaveBeenLastCalledWith('J', []);
    expect(input.plain('F5', ['SHIFT'])).toBe(true);
    await flush();
    expect(store.sendKey).toHaveBeenLastCalledWith('F5', ['SHIFT']);
    expect(armed.has('CTRL')).toBe(true);
  });

  it('plain and gotoSlide tell the typing field the PC text may have changed, like any shortcut', async () => {
    const diverged = vi.fn();
    input.onDiverge(diverged);
    input.plain('J');
    expect(diverged).toHaveBeenCalledTimes(1);
    input.gotoSlide(4);
    expect(diverged).toHaveBeenCalledTimes(2);
    await flush();
  });

  it('pasteText writes a text with lines and pastes it, and tells the typing field that the PC changed', async () => {
    store.capabilities.set([PC_CLIPBOARD_CAPABILITY]);
    const diverged = vi.fn();
    input.onDiverge(diverged);
    const ended = input.pasteText('um\ndois');
    await flush();
    expect(await ended).toEqual({ failure: null, written: true, typed: false });
    // The PC here did not say its system: line breaks go as Windows takes them.
    expect(store.writeClipboard.mock.calls).toEqual([['um\r\ndois']]);
    expect(store.sendKey.mock.calls).toEqual([['V', ['CTRL']]]);
    expect(diverged).toHaveBeenCalledOnce();
  });

  it('pasteText types one line, as the keyboard does, even on a PC with the clipboard', async () => {
    store.capabilities.set([PC_CLIPBOARD_CAPABILITY, PC_KEY_V2_CAPABILITY]);
    const ended = input.pasteText('uma linha');
    await flush();
    expect(await ended).toEqual({ failure: null, written: false, typed: true });
    expect(store.sendText.mock.calls).toEqual([['uma linha']]);
    expect(store.writeClipboard).not.toHaveBeenCalled();
    expect(store.sendKey).not.toHaveBeenCalled();
  });

  for (const [system, capabilities, keys] of [
    ['windows', [PC_KEY_V2_CAPABILITY], ['INSERT', ['SHIFT']]],
    ['linux', [PC_KEY_V2_CAPABILITY], ['INSERT', ['SHIFT']]],
    [undefined, [PC_KEY_V2_CAPABILITY], ['INSERT', ['SHIFT']]],
    ['macos', [PC_KEY_V2_CAPABILITY], ['V', ['WIN']]],
    ['windows', [], ['V', ['CTRL']]],
  ] as const) {
    it(`the paste keys on ${system}, ${capabilities.length ? 'with' : 'without'} Insert`, async () => {
      vi.spyOn(TestBed.inject(PcAvailability), 'status').mockReturnValue(status({ system }));
      store.capabilities.set([PC_CLIPBOARD_CAPABILITY, ...capabilities]);
      const ended = input.pasteText('um\ndois');
      await flush();
      expect((await ended).failure).toBeNull();
      expect(store.sendKey.mock.calls).toEqual([keys]);
    });
  }

  it('with a modifier held (the Alt of the window switcher) plain and gotoSlide send nothing, and held says so', async () => {
    expect(input.held()).toBe(false);
    store.heldKeys.set(['ALT']);
    expect(input.held()).toBe(true);
    const diverged = vi.fn();
    input.onDiverge(diverged);
    expect(input.plain('J')).toBe(false);
    expect(input.gotoSlide(3)).toBe(false);
    await flush();
    expect(store.sendKey).not.toHaveBeenCalled();
    expect(diverged).not.toHaveBeenCalled();
    store.heldKeys.set([]);
    expect(input.plain('J')).toBe(true);
  });

  it('plain and gotoSlide send nothing with the PC away', () => {
    store.phase.set('offline');
    expect(input.plain('J')).toBe(false);
    expect(input.gotoSlide(3)).toBe(false);
    expect(store.sendKey).not.toHaveBeenCalled();
  });

  it('gotoSlide sends the digits and Enter in order, after what was already waiting', async () => {
    let answer!: () => void;
    store.sendKey.mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve(null))),
    );
    input.sendKey('ESCAPE');
    expect(input.gotoSlide(12)).toBe(true);
    answer();
    await flush();
    expect(store.sendKey.mock.calls).toEqual([
      ['ESCAPE', []],
      ['D1', []],
      ['D2', []],
      ['ENTER', []],
    ]);
  });

  it('press does nothing, and spends nothing, with the PC away', () => {
    store.phase.set('offline');
    TestBed.inject(PcArmed).toggle('CTRL');
    expect(input.press('A')).toBe(false);
    expect(store.sendKey).not.toHaveBeenCalled();
    expect(TestBed.inject(PcArmed).has('CTRL')).toBe(true);
    expect(input.canSend).toBe(false);
  });

  it('tells the listeners about a failure, with what failed, until they stop listening', async () => {
    const seen: [string, string][] = [];
    const stop = input.onFailure((failure, kind) => seen.push([failure.kind, kind]));
    store.sendKey.mockResolvedValueOnce({ kind: 'timeout', message: 'Tempo.' });
    input.sendKey('ENTER');
    await flush();
    store.sendText.mockResolvedValueOnce({ kind: 'network', message: 'Rede.' });
    input.edit({ erase: 0, insert: 'a' });
    await flush();
    expect(seen).toEqual([
      ['timeout', 'key'],
      ['network', 'edit'],
    ]);
    stop();
    store.sendKey.mockResolvedValueOnce({ kind: 'timeout', message: 'Tempo.' });
    input.sendKey('ENTER');
    await flush();
    expect(seen).toHaveLength(2);
  });

  it('tells the listeners when the line goes quiet', async () => {
    let idles = 0;
    input.onIdle(() => idles++);
    input.sendKey('ENTER');
    await flush();
    expect(idles).toBe(1);
  });

  it('counts what is waiting', () => {
    store.sendKey.mockReturnValue(new Promise(() => undefined));
    input.sendKey('BACKSPACE');
    input.sendKey('BACKSPACE');
    input.sendKey('BACKSPACE');
    expect(input.pending).toBe(3);
  });

  it('holds automatic reloads while typed text is queued or on its way, and lets go once the PC has it', async () => {
    const unsaved = TestBed.inject(UnsavedWork);
    expect(unsaved.hasUnsaved()).toBe(false);
    const answers: (() => void)[] = [];
    store.sendText.mockImplementation(
      () => new Promise((resolve) => answers.push(() => resolve(null))),
    );
    input.edit({ erase: 0, insert: 'a' });
    input.edit({ erase: 0, insert: 'bc' });
    expect(unsaved.reasons()).toEqual(['live']);
    answers[0]();
    await flush();
    // The first request ended, but the rest of the text has only just left.
    expect(store.sendText).toHaveBeenLastCalledWith('bc');
    expect(unsaved.reasons()).toEqual(['live']);
    answers[1]();
    await flush();
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('what is still waiting never reaches the PC of the next person when the account changes', async () => {
    let answer!: () => void;
    store.sendText.mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve(null))),
    );
    input.edit({ erase: 0, insert: 'a' });
    input.sendKey('ENTER');
    input.sendKey('TAB');
    signIn('bia');
    TestBed.tick();
    answer();
    await flush();
    expect(store.sendKey).not.toHaveBeenCalled();
    expect(input.pending).toBe(0);
    // A pessoa nova digita normalmente.
    input.sendKey('ESCAPE');
    expect(store.sendKey).toHaveBeenCalledExactlyOnceWith('ESCAPE', []);
  });

  it('a request made in the moment between the account change and the clean-up is cancelled, not sent', async () => {
    let answer!: () => void;
    store.sendText.mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve(null))),
    );
    input.edit({ erase: 0, insert: 'a' });
    input.sendKey('ENTER');
    // A conta troca e o próximo passo da fila sai antes de o app limpar a fila.
    signIn('bia');
    answer();
    await flush();
    expect(store.sendKey).not.toHaveBeenCalled();
  });
});

describe('PcInput: text changed outside the field', () => {
  let store: FakePcStore;
  let input: PcInput;
  let diverged: number;

  beforeEach(() => {
    store = createFakePcStore();
    TestBed.configureTestingModule({ providers: [{ provide: PcStore, useValue: store }] });
    input = TestBed.inject(PcInput);
    diverged = 0;
    input.onDiverge(() => diverged++);
  });

  it('a key with a modifier, from the screen, tells the field to start over', () => {
    TestBed.inject(PcArmed).toggle('CTRL');
    input.press('BACKSPACE');
    expect(diverged).toBe(1);
  });

  it('a plain key does not', () => {
    input.press('ENTER');
    expect(diverged).toBe(0);
  });

  it('any shortcut does, even one with no modifier (Space in a video, F5)', () => {
    input.shortcut('F5', []);
    expect(diverged).toBeGreaterThan(0);
  });

  it('a shortcut with the PC away sends nothing and tells nothing', () => {
    store.phase.set('offline');
    expect(input.shortcut('C', ['CTRL'])).toBe(false);
    expect(diverged).toBe(0);
  });

  it('stops telling once the listener is gone', () => {
    let seen = 0;
    const stop = input.onDiverge(() => seen++);
    input.diverge();
    stop();
    input.diverge();
    expect(seen).toBe(1);
  });
});
