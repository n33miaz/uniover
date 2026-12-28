import { TestBed } from '@angular/core/testing';
import { PcArmed } from '../data/pc-armed';
import { PcPrefs } from '../data/pc-prefs';
import { PcStore } from '../data/pc-store';
import { FakePcStore, createFakePcStore } from '../pc-test-kit';
import { PcLiveKeyboard, SENTINEL } from './live-keyboard';
import { ECHO_LINGER_MS } from '../input/typed-echo';

describe('PcLiveKeyboard', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<PcLiveKeyboard>>;
  let field: HTMLTextAreaElement;
  let notices: string[];
  let typingStates: boolean[];

  /** Deixa as continuações dos pedidos já respondidos rodarem. */
  const flush = async () => {
    for (let round = 0; round < 8; round++) await Promise.resolve();
  };

  /** O que o teclado do celular faz: o campo muda e o navegador avisa. */
  function type(value: string) {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  beforeEach(() => {
    store = createFakePcStore();
    notices = [];
    typingStates = [];
    TestBed.configureTestingModule({ providers: [{ provide: PcStore, useValue: store }] });
    fixture = TestBed.createComponent(PcLiveKeyboard);
    fixture.componentInstance.failed.subscribe((message) => notices.push(message));
    fixture.componentInstance.typing.subscribe((state) => typingStates.push(state));
    fixture.detectChanges();
    field = fixture.nativeElement.querySelector('textarea');
  });

  afterEach(() => fixture.destroy());

  describe('the echo of what is typed', () => {
    /** O eco como uma linha só, com as teclas entre colchetes. */
    const echoLine = () =>
      fixture.componentInstance
        .echo()
        .map((segment) => (segment.kind === 'key' ? `[${segment.value}]` : segment.value))
        .join('');

    it('shows what goes to the PC while the keyboard mode is on, with erasing and special keys', async () => {
      fixture.componentInstance.open();
      type(SENTINEL + 'oi');
      await flush();
      type(SENTINEL + 'oii');
      await flush();
      type(SENTINEL + 'oi');
      await flush();
      fixture.componentInstance.press('ENTER');
      fixture.componentInstance.press('LEFT');
      fixture.componentInstance.pressRepeat('RIGHT', 2);
      expect(echoLine()).toBe('oi[⏎][←][→][→]');
    });

    it('the Backspace of the screen and of the phone take the last character back', async () => {
      fixture.componentInstance.open();
      type(SENTINEL + 'abc');
      await flush();
      fixture.componentInstance.press('BACKSPACE');
      expect(echoLine()).toBe('ab');
      fixture.componentInstance.pressRepeat('BACKSPACE', 2);
      expect(echoLine()).toBe('');
    });

    it('a letter turned into a shortcut by an armed key shows as the shortcut', () => {
      fixture.componentInstance.open();
      TestBed.inject(PcArmed).toggle('CTRL');
      type(SENTINEL + 'v');
      expect(echoLine()).toBe('[Ctrl+V]');
    });

    it('the field getting the focus by another way than the keyboard button turns the mode on, and the echo shows the text', async () => {
      field.focus();
      expect(typingStates).toEqual([true]);
      type(SENTINEL + 'oi');
      await flush();
      expect(store.sendText.mock.calls).toEqual([['oi']]);
      expect(echoLine()).toBe('oi');
    });

    it('a composition cut by the keyboard closing (no compositionend) does not swallow what is typed next', async () => {
      fixture.componentInstance.open();
      field.dispatchEvent(new CompositionEvent('compositionstart'));
      field.blur();
      fixture.componentInstance.open();
      expect(document.activeElement).toBe(field);
      type(SENTINEL + 'olá');
      await flush();
      expect(store.sendText.mock.calls).toEqual([['olá']]);
      expect(echoLine()).toBe('olá');
    });

    it('accents composed by the keyboard and an autocorrection show as they end up on the PC', async () => {
      fixture.componentInstance.open();
      field.dispatchEvent(new CompositionEvent('compositionstart'));
      field.value = SENTINEL + 'e';
      field.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: 'e' }),
      );
      await flush();
      field.value = SENTINEL + 'é';
      field.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: 'é' }),
      );
      field.dispatchEvent(new CompositionEvent('compositionend', { data: 'é' }));
      await flush();
      expect(echoLine()).toBe('é');
      field.value = SENTINEL + 'é vc';
      field.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'vc' }),
      );
      await flush();
      field.value = SENTINEL + 'é você';
      field.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          inputType: 'insertReplacementText',
          data: 'você',
        }),
      );
      await flush();
      expect(echoLine()).toBe('é você');
    });

    it('records nothing outside the keyboard mode', () => {
      fixture.componentInstance.press('ENTER');
      type(SENTINEL + 'x');
      expect(fixture.componentInstance.echo()).toEqual([]);
    });

    it('closing the keyboard clears it, and opening again starts empty', async () => {
      fixture.componentInstance.open();
      type(SENTINEL + 'segredo');
      await flush();
      expect(echoLine()).toBe('segredo');
      fixture.componentInstance.close();
      expect(fixture.componentInstance.echo()).toEqual([]);
      fixture.componentInstance.open();
      expect(fixture.componentInstance.echo()).toEqual([]);
    });

    it('floating, it shows the text with the cursor while typing and leaves shortly after the last key', () => {
      vi.useFakeTimers();
      try {
        const strip = () =>
          (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('.echo.floating');
        fixture.componentRef.setInput('floating', true);
        fixture.componentInstance.open();
        fixture.detectChanges();
        expect(strip()).toBeNull();
        type(SENTINEL + 'ola');
        fixture.detectChanges();
        expect(strip()?.querySelector('.echo-text')?.textContent).toBe('ola');
        expect(strip()?.querySelector('.echo-caret')).not.toBeNull();
        expect(strip()?.getAttribute('aria-hidden')).toBe('true');
        vi.advanceTimersByTime(ECHO_LINGER_MS - 1);
        fixture.componentInstance.press('BACKSPACE');
        fixture.detectChanges();
        expect(strip()?.querySelector('.echo-text')?.textContent).toBe('ol');
        vi.advanceTimersByTime(ECHO_LINGER_MS - 1);
        fixture.detectChanges();
        expect(strip()).not.toBeNull();
        vi.advanceTimersByTime(1);
        fixture.detectChanges();
        expect(strip()).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('floating, it respects the choice to hide what is typed', () => {
      TestBed.inject(PcPrefs).set({ showTyped: false });
      fixture.componentRef.setInput('floating', true);
      fixture.componentInstance.open();
      type(SENTINEL + 'abc');
      fixture.detectChanges();
      expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('abc');
      expect((fixture.nativeElement as HTMLElement).querySelector('.echo')).toBeNull();
    });

    it('losing the PC clears it too', async () => {
      fixture.componentInstance.open();
      type(SENTINEL + 'abc');
      await flush();
      fixture.componentRef.setInput('disabled', true);
      fixture.detectChanges();
      expect(fixture.componentInstance.echo()).toEqual([]);
    });

    it('nothing typed is ever written to storage or to the console', async () => {
      const setItem = vi.spyOn(Storage.prototype, 'setItem');
      const logs = [
        vi.spyOn(console, 'log'),
        vi.spyOn(console, 'info'),
        vi.spyOn(console, 'warn'),
        vi.spyOn(console, 'debug'),
      ];
      try {
        fixture.componentInstance.open();
        type(SENTINEL + 'senha123');
        await flush();
        fixture.componentInstance.press('ENTER');
        fixture.componentInstance.close();
        const written = setItem.mock.calls.map((call) => call.join(' ')).join(' ');
        expect(written).not.toContain('senha');
        for (const log of logs) {
          const said = log.mock.calls.map((call) => call.join(' ')).join(' ');
          expect(said).not.toContain('senha');
        }
      } finally {
        vi.restoreAllMocks();
      }
    });

    it('a failed send marks the echo, so it never claims text the PC may not have', async () => {
      store.sendText.mockResolvedValueOnce({
        kind: 'timeout',
        message: 'O PC não respondeu a tempo.',
      });
      fixture.componentInstance.open();
      type(SENTINEL + 'abc');
      await flush();
      expect(echoLine()).toBe('abc[⚠]');
      // O campo recomeçou; apagar agora não finge que tirou o "c".
      fixture.componentInstance.press('BACKSPACE');
      expect(echoLine()).toBe('abc[⚠][⌫]');
    });

    it('does not change what is sent to the PC', async () => {
      fixture.componentInstance.open();
      type(SENTINEL + 'ab');
      await flush();
      fixture.componentInstance.press('TAB');
      expect(store.sendText.mock.calls).toEqual([['ab']]);
      expect(store.sendKey.mock.calls).toEqual([['TAB', []]]);
    });
  });
});
