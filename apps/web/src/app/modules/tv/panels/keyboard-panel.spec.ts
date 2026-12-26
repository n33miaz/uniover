import { TestBed } from '@angular/core/testing';
import { LiveScreenWork } from '../../../core/pwa/live-screen-work';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { TvFailure } from '../data/tv-errors';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, createFakeTvStore } from '../tv-test-kit';
import { KeyboardPanel } from './keyboard-panel';

/** Os tempos padrão do módulo (`TV_CONFIG`): a cauda, o envio demorado e o texto parado na TV. */
const TAIL_MS = 100;
const SLOW_MS = 800;
const SETTLED_MS = 400;

const failed = (kind: TvFailure['kind'], code?: string): TvFailure => ({
  kind,
  message: 'Uma frase de erro.',
  retryAfterSeconds: null,
  help: 'unknown',
  ...(code ? { code } : {}),
});

describe('KeyboardPanel', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<KeyboardPanel>>;
  let root: HTMLElement;
  let done: ReturnType<typeof vi.fn<() => void>>;

  const wait = async (ms = 0) => {
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  };
  const input = () => root.querySelector<HTMLInputElement>('input')!;
  /** O navegador já mudou o valor do campo; o app só vê o evento. */
  const type = async (text: string, init: InputEventInit = {}, caret = text.length) => {
    input().value = text;
    input().setSelectionRange(caret, caret);
    input().dispatchEvent(new InputEvent('input', init));
    await wait();
  };
  const button = (name: string) =>
    root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
  const state = () => root.querySelector<HTMLElement>('.field')!.dataset['state'];
  const spoken = () => root.querySelector('[role="status"]')!.textContent!.trim();
  const sent = () => store.sendText.mock.calls.map((call) => call[0]);
  /** O texto que se vê: tudo menos o que é só do leitor de tela. */
  const visibleText = () => {
    const copy = root.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('.ui-visually-hidden').forEach((el) => el.remove());
    return copy.textContent!.trim();
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    store = createFakeTvStore();
    TestBed.configureTestingModule({ providers: [{ provide: TvStore, useValue: store }] });
    fixture = TestBed.createComponent(KeyboardPanel);
    done = vi.fn<() => void>();
    fixture.componentInstance.done.subscribe(done);
    root = fixture.nativeElement;
    document.body.append(root);
    await wait();
  });

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
    Reflect.deleteProperty(window, 'CloseWatcher');
  });

  describe('only the field', () => {
    it('is a dialog named Teclado that is not modal, with the field, and no Limpar while it is empty', () => {
      const bar = root.querySelector('[role="dialog"]')!;
      expect(bar.getAttribute('aria-label')).toBe('Teclado');
      expect(bar.hasAttribute('aria-modal')).toBe(false);
      expect(input().getAttribute('aria-label')).toBe('Texto para a TV');
      expect(input().placeholder).toBe('Digite na TV');
      expect(button('Limpar')).toBeNull();
      expect(button('Fechar')).not.toBeNull();
    });

    it.each([
      ['empty', async () => undefined],
      ['with the text on the TV', async () => (await type('bat'), wait(SETTLED_MS))],
      ['near the limit', () => type('a'.repeat(199))],
      ['past the limit', () => type('a'.repeat(230))],
      [
        'with the PC away',
        async () => {
          store.canSend.set(false);
          store.disabledReason.set('Uma frase de motivo.');
          await wait();
        },
      ],
      [
        'after a failure',
        async () => {
          store.sendText.mockResolvedValue(failed('timeout'));
          await type('bat');
        },
      ],
    ])('shows no word of status, hint, error or counter %s', async (_name, arrange) => {
      await arrange();
      expect(visibleText()).toBe('');
      expect(root.querySelector('[role="alert"], h2')).toBeNull();
    });

    it('turns off autocorrect and capitalization, and has no maxlength (it counts UTF-16 units)', () => {
      expect(input().getAttribute('autocapitalize')).toBe('off');
      expect(input().getAttribute('autocorrect')).toBe('off');
      expect(input().getAttribute('autocomplete')).toBe('off');
      expect(input().getAttribute('spellcheck')).toBe('false');
      expect(input().getAttribute('enterkeyhint')).toBe('done');
      expect(input().hasAttribute('maxlength')).toBe(false);
    });
  });

  describe('state without words', () => {
    it('stays calm while a send is quick, and moves only when it takes long', async () => {
      let finish: (failure: TvFailure | null) => void = () => undefined;
      store.sendText.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
      await type('bat');
      await wait(SLOW_MS - 1);
      expect(state()).toBe('calm');
      await wait(1);
      expect(state()).toBe('busy');
      finish(null);
      await wait();
      await wait(SETTLED_MS);
      expect(state()).toBe('sent');
      expect(root.querySelector('.mark')).not.toBeNull();
    });

    it('never flickers at each letter: the mark comes when the typing settles, and says it once', async () => {
      const texts = new Set<string>();
      const states = new Set<string | undefined>();
      for (const text of ['b', 'ba', 'bat', 'batm', 'batma']) {
        await type(text);
        await wait(200);
        states.add(state());
        texts.add(spoken());
      }
      expect([...states]).toEqual(['calm']);
      expect([...texts]).toEqual(['']);
      await wait(SETTLED_MS);
      expect(state()).toBe('sent');
      expect(spoken()).toBe('Texto na TV.');
      // Outra letra: a marca sai, e a frase do leitor de tela fica como está (não é dita de novo).
      await type('batman');
      expect(state()).toBe('calm');
      expect(spoken()).toBe('Texto na TV.');
    });

    it('marks what cannot arrive with a color and an icon, before anyone types too', async () => {
      store.canSend.set(false);
      await wait();
      expect(state()).toBe('trouble');
      expect(root.querySelector('.mark')).not.toBeNull();
      expect(spoken()).toBe('O texto não está chegando à TV.');
      store.canSend.set(true);
      await wait();
      expect(state()).toBe('calm');
    });

    it('keeps the mark steady through the retries, and tells what to do when no field is open', async () => {
      store.sendText.mockResolvedValue(failed('command-failed', 'text_field_closed'));
      await type('bat');
      expect(state()).toBe('trouble');
      expect(spoken()).toBe('Abra um campo de texto na TV.');
      let finish: (failure: TvFailure | null) => void = () => undefined;
      store.sendText.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
      await wait(1_000);
      expect(store.sendText).toHaveBeenCalledTimes(2);
      expect(state()).toBe('trouble');
      finish(null);
      await wait();
      await wait(SETTLED_MS);
      expect(state()).toBe('sent');
      expect(spoken()).toBe('Texto na TV.');
    });

    it('takes text_unconfirmed as delivered: no error, no confirmed mark, no second try', async () => {
      store.sendText.mockResolvedValue(failed('command-failed', 'text_unconfirmed'));
      await type('bat');
      await wait(30_000);
      expect(sent()).toEqual(['bat']);
      expect(state()).toBe('calm');
      expect(spoken()).toBe('');
      expect(root.querySelector('.mark')).toBeNull();
    });
  });

  describe('any way of typing', () => {
    it('sends the first letter at once, then the whole text after the tail, and keeps the field', async () => {
      await type('b');
      expect(sent()).toEqual(['b']);
      await type('ba');
      await type('batman');
      expect(sent()).toEqual(['b']);
      await wait(TAIL_MS);
      expect(sent()).toEqual(['b', 'batman']);
      expect(input().value).toBe('batman');
    });

    it('turns the tabs of a paste into spaces and drops the other control characters', async () => {
      await type('um\tdois\u0007 três', { inputType: 'insertFromPaste' });
      expect(input().value).toBe('um dois três');
      expect(sent()).toEqual(['um dois três']);
    });

    it('keeps the first 200 characters of a long paste, never half an emoji', async () => {
      await type('a'.repeat(199) + '👩‍👧' + 'b', { inputType: 'insertFromPaste' });
      expect(input().value).toBe('a'.repeat(199));
      await type('😀'.repeat(230), { inputType: 'insertFromPaste' });
      expect(input().value).toBe('😀'.repeat(200));
      await wait(TAIL_MS);
      expect(sent()).toEqual(['a'.repeat(199), '😀'.repeat(200)]);
    });

    it('refuses the new letter in a full field, not the end of the text, and keeps the caret there', async () => {
      const full = 'a'.repeat(100) + 'b'.repeat(100);
      await type(full);
      await type('a'.repeat(100) + 'x' + 'b'.repeat(100), {}, 101);
      expect(input().value).toBe(full);
      expect(input().selectionStart).toBe(100);
      await wait(1_000);
      expect(sent()).toEqual([full]);
    });

    it('sends a word replaced by the suggestion in the middle of a composition, without touching the field', async () => {
      const written = vi.spyOn(input(), 'value', 'set');
      input().dispatchEvent(new CompositionEvent('compositionstart'));
      await type('btaman', { isComposing: true, inputType: 'insertCompositionText' });
      await type('batman', { isComposing: true, inputType: 'insertCompositionText' });
      await wait(TAIL_MS);
      input().dispatchEvent(new CompositionEvent('compositionend'));
      await type('batman ', { inputType: 'insertText' });
      await wait(TAIL_MS);
      expect(sent()).toEqual(['btaman', 'batman', 'batman ']);
      // Só o próprio teste escreveu no campo.
      expect(written).toHaveBeenCalledTimes(3);
    });

    it.each([
      ['compositionend first', ['end', 'input']],
      ['input first', ['input', 'end']],
    ])(
      'puts a field past the limit right only when the composition ends (%s)',
      async (_n, order) => {
        input().dispatchEvent(new CompositionEvent('compositionstart'));
        await type('a'.repeat(205), { isComposing: true });
        expect(input().value).toHaveLength(205);
        expect(sent()).toEqual(['a'.repeat(200)]);
        for (const step of order) {
          if (step === 'end') input().dispatchEvent(new CompositionEvent('compositionend'));
          else input().dispatchEvent(new InputEvent('input'));
        }
        await wait(TAIL_MS);
        expect(input().value).toHaveLength(200);
        expect(sent()).toEqual(['a'.repeat(200)]);
      },
    );
  });

  describe('it arrives by itself', () => {
    it('sends again after text_field_closed, with a growing wait, and no other letter', async () => {
      store.sendText.mockResolvedValue(failed('command-failed', 'text_field_closed'));
      await type('bat');
      const at: number[] = [];
      for (let second = 1; second <= 17; second++) {
        const before = sent().length;
        await wait(1_000);
        if (sent().length > before) at.push(second);
      }
      expect(at).toEqual([1, 3, 7, 12, 17]);
      store.sendText.mockResolvedValue(null);
      await wait(5_000);
      await wait(SETTLED_MS);
      expect(state()).toBe('sent');
      const total = sent().length;
      await wait(60_000);
      expect(sent()).toHaveLength(total);
      expect(new Set(sent())).toEqual(new Set(['bat']));
    });

    it('sends at once when the remote can send again', async () => {
      store.canSend.set(false);
      await type('bat');
      await wait(10_000);
      expect(sent()).toEqual([]);
      store.canSend.set(true);
      await wait();
      expect(sent()).toEqual(['bat']);
    });

    it('sends at once when the network returns, without waiting for the next try', async () => {
      store.sendText.mockResolvedValueOnce(failed('network'));
      await type('bat');
      store.link.set('offline');
      await wait();
      store.link.set('ok');
      await wait();
      expect(sent().at(-1)).toBe('bat');
      expect(sent().length).toBeGreaterThan(1);
      await wait(SETTLED_MS);
      expect(state()).toBe('sent');
    });

    it('stops trying when the bar goes away', async () => {
      store.sendText.mockResolvedValue(failed('timeout'));
      await type('bat');
      fixture.destroy();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sent()).toEqual(['bat', 'bat']);
    });
  });

  describe('keys and buttons', () => {
    it('Enter sends right away and closes the phone keyboard, and never presses a key of the TV', async () => {
      fixture.componentInstance.focus();
      expect(document.activeElement).toBe(input());
      await type('b');
      await type('bat');
      root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      expect(sent()).toEqual(['b', 'bat']);
      expect(document.activeElement).not.toBe(input());
      expect(store.sendKey).not.toHaveBeenCalled();
    });

    it('Limpar empties the phone field and the TV field at once, and keeps the focus in the field', async () => {
      await type('bat');
      const clear = button('Limpar')!;
      const press = new MouseEvent('mousedown', { cancelable: true });
      clear.dispatchEvent(press);
      expect(press.defaultPrevented).toBe(true);
      clear.click();
      await wait();
      expect(input().value).toBe('');
      expect(sent()).toEqual(['bat', '']);
      expect(document.activeElement).toBe(input());
      expect(button('Limpar')).toBeNull();
    });

    it('Limpar while the text is still going out sends the empty text right after it', async () => {
      let finish: (failure: TvFailure | null) => void = () => undefined;
      store.sendText.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
      await type('bat');
      button('Limpar')!.click();
      expect(sent()).toEqual(['bat']);
      finish(null);
      await wait();
      expect(sent()).toEqual(['bat', '']);
    });

    it('Fechar asks to close, and what was pending goes when the bar leaves', async () => {
      await type('b');
      await type('bat');
      button('Fechar')!.click();
      expect(done).toHaveBeenCalledTimes(1);
      fixture.destroy();
      expect(sent()).toEqual(['b', 'bat']);
    });

    it('opening and closing without typing sends nothing', () => {
      fixture.destroy();
      expect(sent()).toEqual([]);
    });

    it('Esc closes it from anywhere on the remote, but not from a dialog above it nor in a composition', () => {
      const escape = (target: EventTarget, init: KeyboardEventInit = {}) =>
        target.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init }),
        );
      const dialog = document.createElement('dialog');
      document.body.append(dialog);
      escape(dialog);
      dialog.remove();
      escape(input(), { isComposing: true });
      expect(done).not.toHaveBeenCalled();
      escape(document.body);
      expect(done).toHaveBeenCalledTimes(1);
    });

    it('the Back of Android closes it, where the browser hands it over', () => {
      const watchers: { onclose: (() => void) | null; destroy: () => void }[] = [];
      Object.assign(window, {
        CloseWatcher: class {
          onclose: (() => void) | null = null;
          readonly destroy = vi.fn();
          constructor() {
            watchers.push(this);
          }
        },
      });
      const other = TestBed.createComponent(KeyboardPanel);
      const closed = vi.fn();
      other.componentInstance.done.subscribe(closed);
      watchers[0].onclose!();
      expect(closed).toHaveBeenCalledTimes(1);
      other.destroy();
      expect(watchers[0].destroy).toHaveBeenCalled();
    });
  });

  describe('automatic reloads', () => {
    it('wait while the TV does not have the text, and go once it does, with the bar open', async () => {
      TestBed.inject(LiveScreenWork).start();
      const unsaved = TestBed.inject(UnsavedWork);
      await type('o');
      await type('oi');
      expect(unsaved.reasons()).toContain('live');
      expect(unsaved.needsConfirmation()).toBe(false);
      await wait(TAIL_MS);
      expect(sent().at(-1)).toBe('oi');
      expect(unsaved.hasUnsaved()).toBe(false);
    });

    it('keep waiting when the text did not reach the TV', async () => {
      store.sendText.mockResolvedValue(failed('timeout'));
      await type('oi');
      await wait(TAIL_MS);
      expect(TestBed.inject(UnsavedWork).reasons()).toContain('live');
    });
  });
});
