import { TestBed } from '@angular/core/testing';
import { PcPrefs } from '../data/pc-prefs';
import { PcStore } from '../data/pc-store';
import { PC_CLIPBOARD_CAPABILITY } from '../data/pc-types';
import { FakePcStore, createFakePcStore } from '../pc-test-kit';
import { PcLiveKeyboard } from './live-keyboard';

describe('PcLiveKeyboard: the paste button of the line', () => {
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
    TestBed.configureTestingModule({ providers: [{ provide: PcStore, useValue: store }] });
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

  it('pastes even a short text through the clipboard of the PC, in one tap', async () => {
    readText.mockResolvedValueOnce('curto');
    open({ readText });
    expect(button().getAttribute('aria-label')).toBe('Colar no PC');
    await tap();
    expect(store.writeClipboard.mock.calls).toEqual([['curto']]);
    expect(store.sendKey.mock.calls).toEqual([['V', ['CTRL']]]);
    expect(fixture.componentInstance.active).toBe(true);
    expect(notices).toEqual([]);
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
    expect(store.writeClipboard.mock.calls).toEqual([['curto']]);
    expect(store.sendKey.mock.calls).toEqual([['V', ['CTRL']]]);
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

  it('is not there when the phone cannot be read', () => {
    open({});
    expect(button()).toBeNull();
    fixture.componentRef.setInput('floating', true);
    fixture.detectChanges();
    expect(button()).toBeNull();
  });
});
