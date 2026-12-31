import { TestBed } from '@angular/core/testing';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { PcStore } from '../data/pc-store';
import { PC_CLIPBOARD_CAPABILITY } from '../data/pc-types';
import { FakePcStore, createFakePcStore } from '../pc-test-kit';
import { PcLiveKeyboard, SENTINEL } from './live-keyboard';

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

  it('never refills or sends Backspace for padding lost during composition', async () => {
    field.dispatchEvent(new Event('compositionstart'));
    type('');
    await flush();
    expect(field.value).toBe('');
    type(SENTINEL);
    field.dispatchEvent(new Event('compositionend'));
    await flush();
    expect(store.sendKey).not.toHaveBeenCalled();
  });

  function compose(value: string) {
    field.value = SENTINEL + value;
    field.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        inputType: 'insertCompositionText',
        isComposing: true,
      }),
    );
  }

  it('sends each Android input before the composition ends', async () => {
    field.dispatchEvent(new CompositionEvent('compositionstart'));
    compose('o');
    expect(store.sendText.mock.calls).toEqual([['o']]);
    await flush();
    compose('ol');
    expect(store.sendText.mock.calls).toEqual([['o'], ['l']]);
    await flush();
    compose('ola');
    expect(store.sendText.mock.calls).toEqual([['o'], ['l'], ['a']]);
    field.dispatchEvent(new CompositionEvent('compositionend', { data: 'ola' }));
    type(SENTINEL + 'ola');
    await flush();
    expect(store.sendText.mock.calls).toEqual([['o'], ['l'], ['a']]);
    expect(store.sendKey).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'reconciles autocorrect once (value changes before end: %s)',
    async (beforeEnd) => {
      field.dispatchEvent(new CompositionEvent('compositionstart'));
      compose('o');
      await flush();
      compose('ol');
      await flush();
      compose('ola');
      await flush();

      if (beforeEnd) field.value = SENTINEL + 'olá';
      field.dispatchEvent(new CompositionEvent('compositionend', { data: 'olá' }));
      type(SENTINEL + 'olá');
      await flush();
      expect(store.sendText.mock.calls).toEqual([['o'], ['l'], ['a'], ['á']]);
      expect(store.sendKey.mock.calls).toEqual([['BACKSPACE', []]]);
    },
  );

  it('sends deletion while Android is still composing', async () => {
    field.dispatchEvent(new CompositionEvent('compositionstart'));
    compose('o');
    await flush();
    compose('ol');
    await flush();
    compose('o');
    expect(store.sendKey.mock.calls).toEqual([['BACKSPACE', []]]);
    field.dispatchEvent(new CompositionEvent('compositionend', { data: 'o' }));
    await flush();
    expect(store.sendText.mock.calls).toEqual([['o'], ['l']]);
    expect(store.sendKey.mock.calls).toEqual([['BACKSPACE', []]]);
  });

  it('replaces the visible dead-key accent with Backspace and the accented letter', async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Dead', bubbles: true }));
    field.dispatchEvent(new CompositionEvent('compositionstart'));
    compose('´');
    expect(store.sendText.mock.calls).toEqual([['´']]);
    await flush();
    compose('á');
    expect(store.sendKey.mock.calls).toEqual([['BACKSPACE', []]]);
    field.dispatchEvent(new CompositionEvent('compositionend', { data: 'á' }));
    type(SENTINEL + 'á');
    await flush();
    expect(store.sendText.mock.calls).toEqual([['´'], ['á']]);
    expect(store.sendKey.mock.calls).toEqual([['BACKSPACE', []]]);
  });

  it('discards deletion and autocorrect after a send fails during composition', async () => {
    field.dispatchEvent(new CompositionEvent('compositionstart'));
    compose('te');
    await flush();
    store.sendText.mockResolvedValueOnce({ kind: 'timeout', message: 'Tempo.' });
    compose('tes');
    await flush();
    compose('t');
    compose('teste');
    field.value = SENTINEL + 'testes';
    field.dispatchEvent(new CompositionEvent('compositionend', { data: 'testes' }));
    await flush();
    expect(store.sendText.mock.calls).toEqual([['te'], ['s']]);
    expect(store.sendKey).not.toHaveBeenCalled();
  });

  it('keeps a late composition end discarded when a blur cuts a composition whose send failed', async () => {
    fixture.componentInstance.open();
    field.dispatchEvent(new CompositionEvent('compositionstart'));
    compose('te');
    await flush();
    store.sendText.mockResolvedValueOnce({ kind: 'timeout', message: 'Tempo.' });
    compose('tes');
    await flush();
    field.blur();
    field.value = SENTINEL + 'tex';
    field.dispatchEvent(new CompositionEvent('compositionend', { data: 'tex' }));
    await flush();
    expect(store.sendText.mock.calls).toEqual([['te'], ['s']]);
    expect(store.sendKey).not.toHaveBeenCalled();
    // O recomeço roda mesmo assim: o campo volta ao preenchimento.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(field.value).toBe(SENTINEL);
  });

  it('pastes the final long dictation once through the PC clipboard', async () => {
    store.capabilities.set([PC_CLIPBOARD_CAPABILITY]);
    const dictated = 'Esta frase ditada pelo teclado tem mais de quarenta caracteres.';
    field.dispatchEvent(new CompositionEvent('compositionstart'));
    compose(dictated.slice(0, -1));
    await flush();
    expect(store.writeClipboard).not.toHaveBeenCalled();
    compose(dictated);
    field.dispatchEvent(new CompositionEvent('compositionend', { data: dictated }));
    await flush();
    expect(store.writeClipboard.mock.calls).toEqual([[dictated]]);
    expect(store.sendKey.mock.calls).toEqual([['V', ['CTRL']]]);
    expect(store.sendText).not.toHaveBeenCalled();
  });

  it('holds automatic reloads while a long dictation waits for its final text, and not with the field idle', async () => {
    const unsaved = TestBed.inject(UnsavedWork);
    store.capabilities.set([PC_CLIPBOARD_CAPABILITY]);
    expect(unsaved.hasUnsaved()).toBe(false);
    const dictated = 'Esta frase ditada pelo teclado tem mais de quarenta caracteres.';
    field.dispatchEvent(new CompositionEvent('compositionstart'));
    compose(dictated);
    await flush();
    expect(store.writeClipboard).not.toHaveBeenCalled();
    expect(unsaved.reasons()).toEqual(['live']);
    field.dispatchEvent(new CompositionEvent('compositionend', { data: dictated }));
    await flush();
    expect(store.writeClipboard).toHaveBeenCalledOnce();
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('pastes a long insertion only after the browser has inserted all of it', async () => {
    store.capabilities.set([PC_CLIPBOARD_CAPABILITY]);
    const line = 'Uma sugestao do teclado com mais de quarenta caracteres.';
    const insert = (text: string, inputType = 'insertText') => {
      const before = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType });
      if (!field.dispatchEvent(before)) return;
      field.value += text;
      field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType }));
    };
    // WebKit inserts a text with line breaks in steps, each with its own event, in the same task.
    insert(line);
    insert('\n', 'insertParagraph');
    insert('segunda linha');
    await new Promise((resolve) => setTimeout(resolve, 5));
    await flush();
    expect(store.writeClipboard.mock.calls).toEqual([[`${line}\r\nsegunda linha`]]);
    expect(store.sendKey.mock.calls).toEqual([['V', ['CTRL']]]);
    expect(store.sendText).not.toHaveBeenCalled();
  });

  it('sends iPhone insertText events as they arrive without composition', async () => {
    for (const [index, letter] of Array.from('ola').entries()) {
      field.value += letter;
      field.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertText', data: letter }),
      );
      expect(store.sendText.mock.calls.map(([text]) => text)).toEqual(
        Array.from('ola').slice(0, index + 1),
      );
      await flush();
    }
  });
});

describe('PcLiveKeyboard: round two', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<PcLiveKeyboard>>;
  let field: HTMLTextAreaElement;
  let notices: string[];
  let typingStates: boolean[];

  const flush = async () => {
    for (let round = 0; round < 8; round++) await Promise.resolve();
  };
  function type(value: string) {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const key = (name: string, extra: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', {
      key: name,
      bubbles: true,
      cancelable: true,
      ...extra,
    });
    field.dispatchEvent(event);
    return event;
  };

  beforeEach(() => {
    localStorage.clear();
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

  describe('composition', () => {
    it('Enter while composing (or keyCode 229) is the keyboard committing a word, not a key for the PC', () => {
      const composing = key('Enter', { isComposing: true });
      expect(composing.defaultPrevented).toBe(false);
      const ime = key('Enter', { keyCode: 229 });
      expect(ime.defaultPrevented).toBe(false);
      key('Tab', { isComposing: true });
      field.setSelectionRange(0, 0);
      key('Backspace', { isComposing: true });
      key('Backspace', { keyCode: 229 });
      expect(store.sendKey).not.toHaveBeenCalled();
    });

    it('a line break reported by beforeinput while composing is left alone', () => {
      const event = new Event('beforeinput', { bubbles: true, cancelable: true });
      Object.assign(event, { inputType: 'insertLineBreak', isComposing: true });
      field.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(store.sendKey).not.toHaveBeenCalled();
    });

    it('Enter outside a composition still goes to the PC', () => {
      const enter = key('Enter');
      expect(enter.defaultPrevented).toBe(true);
      expect(store.sendKey).toHaveBeenCalledWith('ENTER', []);
    });
  });

  describe('a text pasted with several lines', () => {
    it('is typed line by line, with Enter between them (the field takes line breaks)', async () => {
      expect(field.tagName).toBe('TEXTAREA');
      type(SENTINEL + 'um\ndois\r\ntrês');
      await flush();
      await flush();
      expect(store.sendText.mock.calls.map(([text]) => text)).toEqual(['um', 'dois', 'três']);
      expect(store.sendKey.mock.calls.map(([name]) => name)).toEqual(['ENTER', 'ENTER']);
    });
  });
});
