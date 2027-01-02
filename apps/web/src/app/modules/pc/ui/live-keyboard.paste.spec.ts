import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcChoice } from '../../../core/direct/pc-choice';
import { SessionState } from '../../../core/session/session-state';
import { PcPrefs } from '../data/pc-prefs';
import { PcStore } from '../data/pc-store';
import { PC_CLIPBOARD_CAPABILITY } from '../data/pc-types';
import { FAILURE, FakePcStore, createFakePcStore } from '../pc-test-kit';
import { PcLiveKeyboard } from './live-keyboard';

describe('PcLiveKeyboard: the paste button of the line', () => {
  const accountId = signal('account-a');
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<PcLiveKeyboard>>;
  let notices: string[];

  const flush = async () => {
    for (let round = 0; round < 8; round++) await Promise.resolve();
  };

  beforeEach(() => {
    localStorage.clear();
    store = createFakePcStore();
    notices = [];
    accountId.set('account-a');
    TestBed.configureTestingModule({
      providers: [
        { provide: PcStore, useValue: store },
        { provide: SessionState, useValue: { accountId } },
      ],
    });
    fixture = TestBed.createComponent(PcLiveKeyboard);
    fixture.componentInstance.failed.subscribe((message) => notices.push(message));
    fixture.detectChanges();
  });
  afterEach(() => fixture.destroy());

  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const readText = vi.fn<() => Promise<string>>();
  const button = () => fixture.nativeElement.querySelector('.echo-paste') as HTMLButtonElement;
  function open(clipboard: unknown): void {
    Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
    fixture.destroy();
    fixture = TestBed.createComponent(PcLiveKeyboard);
    fixture.componentInstance.failed.subscribe((message) => notices.push(message));
    fixture.detectChanges();
    fixture.componentInstance.open();
    fixture.detectChanges();
  }
  async function tap(): Promise<void> {
    button().dispatchEvent(new Event('pointerdown', { bubbles: true }));
    button().click();
    await flush();
    await flush();
  }

  beforeEach(() => {
    readText.mockReset();
    store.capabilities.set([PC_CLIPBOARD_CAPABILITY]);
  });
  afterEach(() => {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else Reflect.deleteProperty(navigator, 'clipboard');
  });

  const echo = () =>
    fixture.componentInstance
      .echo()
      .map((segment) => segment.value)
      .join('');

  it('types a text of one line on the PC, in one tap, and leaves its clipboard alone', async () => {
    readText.mockResolvedValueOnce('curto');
    open({ readText });
    expect(button().getAttribute('aria-label')).toBe('Colar no PC');
    await tap();
    expect(store.sendText.mock.calls).toEqual([['curto']]);
    expect(store.writeClipboard).not.toHaveBeenCalled();
    expect(store.sendKey).not.toHaveBeenCalled();
    expect(fixture.componentInstance.active).toBe(true);
    expect(notices).toEqual([]);
  });

  it('sends a text with lines by the clipboard, and says that it can be pasted there by hand', async () => {
    readText.mockResolvedValueOnce('um\ndois');
    open({ readText });
    await tap();
    expect(store.writeClipboard.mock.calls).toEqual([['um\r\ndois']]);
    expect(store.sendKey.mock.calls).toEqual([['V', ['CTRL']]]);
    expect(store.sendText).not.toHaveBeenCalled();
    expect(notices).toEqual(['O texto já está no PC. Se não apareceu, é só colar lá.']);
  });

  it('shows the text in the echo only once it was sent, before what was typed meanwhile', async () => {
    let answer!: (failure: null) => void;
    store.sendText.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    readText.mockResolvedValueOnce('colado');
    open({ readText });
    await tap();
    fixture.componentInstance.press('SPACE');
    expect(echo()).toBe('');
    answer(null);
    await flush();
    expect(echo()).toBe('colado ');
  });

  it('a refused paste is not in the echo, and another tap sends it again', async () => {
    readText.mockResolvedValue('colado');
    store.sendText.mockResolvedValueOnce(FAILURE);
    open({ readText });
    await tap();
    expect(echo()).toBe('');
    expect(notices).toEqual([FAILURE.message]);
    await tap();
    expect(store.sendText.mock.calls).toEqual([['colado'], ['colado']]);
    expect(echo()).toBe('colado');
  });

  it('a paste that stopped half way says so, and marks the echo', async () => {
    readText.mockResolvedValueOnce('a'.repeat(201));
    store.sendText.mockResolvedValueOnce(null).mockResolvedValueOnce(FAILURE);
    open({ readText });
    await tap();
    expect(notices).toEqual(['Parte do texto pode não ter chegado.']);
    expect(echo()).toBe('⚠');
  });

  it('a text with lines that could not be written is never typed, line by line, instead', async () => {
    readText.mockResolvedValueOnce('um\ndois');
    store.writeClipboard.mockResolvedValueOnce(FAILURE);
    open({ readText });
    await tap();
    expect(store.sendText).not.toHaveBeenCalled();
    expect(store.sendKey).not.toHaveBeenCalled();
    expect(echo()).toBe('');
    expect(notices).toEqual([FAILURE.message]);
  });

  it('with only the paste keys refused, says why and that the text is on the PC', async () => {
    readText.mockResolvedValueOnce('um\ndois');
    store.sendKey.mockResolvedValueOnce(FAILURE);
    open({ readText });
    await tap();
    expect(notices).toEqual([
      `${FAILURE.message} O texto já está no PC. Se não apareceu, é só colar lá.`,
    ]);
    expect(echo()).toBe('');
  });

  it('a paste that ends after the keyboard was closed shows nothing in the next session', async () => {
    let answer!: (failure: null) => void;
    store.sendText.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    readText.mockResolvedValueOnce('segredo');
    open({ readText });
    await tap();
    fixture.componentInstance.close();
    fixture.componentInstance.open();
    answer(null);
    await flush();
    expect(echo()).toBe('');
  });

  it('types the text on a PC that does not declare the clipboard', async () => {
    store.capabilities.set([]);
    readText.mockResolvedValueOnce('curto');
    open({ readText });
    await tap();
    expect(store.writeClipboard).not.toHaveBeenCalled();
    expect(store.sendText.mock.calls).toEqual([['curto']]);
  });

  it('says what to do when the phone refuses the read, and when nothing is copied', async () => {
    open({ readText });
    readText.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
    await tap();
    expect(notices.at(-1)).toContain('Toque de novo');
    readText.mockResolvedValueOnce('');
    await tap();
    expect(notices.at(-1)).toContain('Nada copiado');
    expect(store.sendKey).not.toHaveBeenCalled();
  });

  it('floating, it is there from the start of the typing, with the same command, and leaves with it', async () => {
    readText.mockResolvedValueOnce('curto');
    open({ readText });
    fixture.componentRef.setInput('floating', true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.echo')).toBeNull();
    await tap();
    expect(store.sendText.mock.calls).toEqual([['curto']]);
    expect(store.writeClipboard).not.toHaveBeenCalled();
    expect(store.sendKey).not.toHaveBeenCalled();
    expect(fixture.componentInstance.active).toBe(true);
    fixture.componentInstance.close();
    fixture.detectChanges();
    expect(button()).toBeNull();
  });

  it('floating, it stands at the end of the line, also with the text hidden', () => {
    open({ readText });
    TestBed.inject(PcPrefs).set({ showTyped: false });
    fixture.componentRef.setInput('floating', true);
    fixture.detectChanges();
    expect(button().classList).toContain('floating');
    TestBed.inject(PcPrefs).set({ showTyped: true });
    fixture.componentInstance.press('ENTER');
    fixture.detectChanges();
    const line = fixture.nativeElement.querySelector('.echo.floating') as HTMLElement;
    expect(line.classList).toContain('with-paste');
  });

  describe('with the read still on its way', () => {
    let read!: (text: string) => void;
    const choose = (id: string) => TestBed.inject(PcChoice).choose({ id, name: id });
    const answer = async () => {
      // The line of input takes the new account and PC before the phone answers.
      TestBed.tick();
      read('curto');
      await flush();
      await flush();
    };
    const nothingSent = () => {
      expect(store.sendText).not.toHaveBeenCalled();
      expect(store.writeClipboard).not.toHaveBeenCalled();
      expect(store.sendKey).not.toHaveBeenCalled();
      expect(notices).toEqual([]);
    };

    beforeEach(async () => {
      readText.mockReturnValueOnce(new Promise((resolve) => (read = resolve)));
      choose('pc-a');
      open({ readText });
      await tap();
    });

    it('sends the text when the account and the PC are still the same', async () => {
      await answer();
      expect(store.sendText.mock.calls).toEqual([['curto']]);
    });

    it('sends and says nothing when the PC changes during the read', async () => {
      choose('pc-b');
      await answer();
      nothingSent();
    });

    it('sends and says nothing when the account changes during the read', async () => {
      accountId.set('account-b');
      await answer();
      nothingSent();
    });

    it('sends nothing when the page is closed during the read', async () => {
      fixture.destroy();
      await answer();
      nothingSent();
    });
  });

  it('is not there when the phone cannot be read', () => {
    open({});
    expect(button()).toBeNull();
    fixture.componentRef.setInput('floating', true);
    fixture.detectChanges();
    expect(button()).toBeNull();
  });
});
