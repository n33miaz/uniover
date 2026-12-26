import { TestBed } from '@angular/core/testing';
import { LiveScreenWork } from '../../../core/pwa/live-screen-work';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { PcArmed } from '../data/pc-armed';
import { PcInput } from '../data/pc-input';
import { PcPrefs } from '../data/pc-prefs';
import { PcStore } from '../data/pc-store';
import { PC_CLIPBOARD_CAPABILITY } from '../data/pc-types';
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

  it('starts with the invisible padding, so Backspace on an empty field still has something to delete', () => {
    expect(field.value).toBe(SENTINEL);
    expect(field.getAttribute('aria-label')).toBe('Digitar no PC');
    expect(field.getAttribute('autocorrect')).toBe('off');
    expect(field.getAttribute('autocapitalize')).toBe('off');
    expect(field.getAttribute('spellcheck')).toBe('false');
  });

  it('a typed letter goes to the PC at once, with no send button', () => {
    type(SENTINEL + 'a');
    expect(store.sendText.mock.calls).toEqual([['a']]);
  });

  it('accents and emoji go whole', async () => {
    type(SENTINEL + 'olá');
    await flush();
    type(SENTINEL + 'olá 😀');
    expect(store.sendText.mock.calls).toEqual([['olá'], [' 😀']]);
  });

  it('what is typed while a request is in flight joins into one request', async () => {
    let finish!: () => void;
    store.sendText.mockImplementationOnce(
      () => new Promise((resolve) => (finish = () => resolve(null))),
    );
    type(SENTINEL + 'a');
    type(SENTINEL + 'ab');
    type(SENTINEL + 'abc');
    type(SENTINEL + 'abcd');
    expect(store.sendText.mock.calls).toEqual([['a']]);
    finish();
    await flush();
    expect(store.sendText.mock.calls).toEqual([['a'], ['bcd']]);
  });

  it('deleting a typed letter sends Backspace', async () => {
    type(SENTINEL + 'ab');
    await flush();
    type(SENTINEL + 'a');
    expect(store.sendKey.mock.calls).toEqual([['BACKSPACE', []]]);
  });

  it('a word swapped by the keyboard erases the old one and types the new one, in order', async () => {
    type(SENTINEL + 'helo');
    await flush();
    type(SENTINEL + 'hello');
    await flush();
    type(SENTINEL + 'hullo');
    await flush();
    expect(store.sendText.mock.calls.map(([text]) => text)).toEqual(['helo', 'lo', 'ullo']);
    // "helo" -> "hello" apaga uma letra; "hello" -> "hullo" apaga "ello" (quatro) e digita "ullo".
    expect(store.sendKey.mock.calls.filter(([key]) => key === 'BACKSPACE')).toHaveLength(5);
  });

  it('Enter and Tab are keys, never text, and the default of the field is cancelled', () => {
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    field.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(store.sendKey).toHaveBeenLastCalledWith('ENTER', []);
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    field.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(store.sendText).not.toHaveBeenCalled();
  });

  it('a line break the keyboard reports through beforeinput is Enter too', () => {
    const event = new Event('beforeinput', { bubbles: true, cancelable: true });
    Object.assign(event, { inputType: 'insertLineBreak' });
    field.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(store.sendKey).toHaveBeenCalledWith('ENTER', []);
  });

  it('Backspace with nothing left before the caret still reaches the PC', async () => {
    field.setSelectionRange(0, 0);
    const key = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true });
    field.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(true);
    expect(store.sendKey).toHaveBeenCalledWith('BACKSPACE', []);
    await flush();

    store.sendKey.mockClear();
    const before = new Event('beforeinput', { bubbles: true, cancelable: true });
    Object.assign(before, { inputType: 'deleteContentBackward' });
    field.dispatchEvent(before);
    expect(before.defaultPrevented).toBe(true);
    expect(store.sendKey).toHaveBeenCalledWith('BACKSPACE', []);
  });

  it('Backspace with the caret inside the text is left to the field, which then reports the change', () => {
    field.setSelectionRange(SENTINEL.length, SENTINEL.length);
    const key = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true });
    field.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(false);
    expect(store.sendKey).not.toHaveBeenCalled();
  });

  it('typing with the caret before the padding sends the letter alone, never the padding', async () => {
    type('c' + SENTINEL);
    await flush();
    expect(store.sendText.mock.calls).toEqual([['c']]);
    expect(store.sendKey).not.toHaveBeenCalled();
  });

  it('selecting everything and typing over erases only what the PC really has', async () => {
    type(SENTINEL + 'ab');
    await flush();
    type('c');
    await flush();
    expect(store.sendKey.mock.calls.filter(([key]) => key === 'BACKSPACE')).toHaveLength(2);
    expect(store.sendText.mock.calls.map(([text]) => text)).toEqual(['ab', 'c']);
  });

  it('deleting into the padding sends Backspace too', () => {
    type(SENTINEL.slice(1));
    expect(store.sendKey.mock.calls).toEqual([['BACKSPACE', []]]);
  });

  it('with Ctrl armed, a single letter is the shortcut, not text, and leaves the field', async () => {
    TestBed.inject(PcArmed).toggle('CTRL');
    type(SENTINEL + 'c');
    expect(store.sendKey).toHaveBeenCalledExactlyOnceWith('C', ['CTRL']);
    expect(store.sendText).not.toHaveBeenCalled();
    expect(field.value).toBe(SENTINEL);
    expect(TestBed.inject(PcArmed).armed().size).toBe(0);
    await flush();
    // O campo não guardou a letra: apagar depois não manda um Backspace de um texto que o PC nunca recebeu.
    type(SENTINEL + 'x');
    expect(store.sendText).toHaveBeenCalledWith('x');
  });

  it('other text with a key armed goes as text and lets the armed key go', () => {
    TestBed.inject(PcArmed).toggle('ALT');
    type(SENTINEL + 'ção');
    expect(store.sendText).toHaveBeenCalledWith('ção');
    expect(TestBed.inject(PcArmed).armed().size).toBe(0);
  });

  describe('keys held down on a PC with pc.key.v2', () => {
    it('Backspace in a batch sends one request with the count and takes that many characters out of the field', async () => {
      type(SENTINEL + 'abcd');
      await flush();
      store.sendKey.mockClear();
      fixture.componentInstance.pressRepeat('BACKSPACE', 3);
      expect(store.sendKey).toHaveBeenCalledExactlyOnceWith('BACKSPACE', [], { repeat: 3 });
      expect(field.value).toBe(SENTINEL + 'a');
    });

    it('an arrow in a batch sends the count and leaves the field alone', async () => {
      type(SENTINEL + 'abc');
      await flush();
      store.sendKey.mockClear();
      fixture.componentInstance.pressRepeat('LEFT', 4);
      expect(store.sendKey).toHaveBeenCalledExactlyOnceWith('LEFT', [], { repeat: 4 });
      expect(field.value).toBe(SENTINEL + 'abc');
    });

    it('the armed keys go with the batch and the field starts over (the PC text changed by the shortcut)', async () => {
      type(SENTINEL + 'abc');
      await flush();
      store.sendKey.mockClear();
      TestBed.inject(PcArmed).toggle('CTRL');
      fixture.componentInstance.pressRepeat('BACKSPACE', 2);
      expect(store.sendKey).toHaveBeenCalledExactlyOnceWith('BACKSPACE', ['CTRL'], { repeat: 2 });
      expect(field.value).toBe(SENTINEL);
    });

    it('sends nothing with the PC away', () => {
      store.phase.set('offline');
      fixture.componentInstance.pressRepeat('BACKSPACE', 3);
      expect(store.sendKey).not.toHaveBeenCalled();
    });
  });

  describe('keys from the screen', () => {
    it('go through the same line, after the text typed before them', async () => {
      let finish!: () => void;
      store.sendText.mockImplementationOnce(
        () => new Promise((resolve) => (finish = () => resolve(null))),
      );
      type(SENTINEL + 'oi');
      fixture.componentInstance.press('ENTER');
      expect(store.sendKey).not.toHaveBeenCalled();
      finish();
      await flush();
      expect(store.sendKey).toHaveBeenCalledWith('ENTER', []);
    });

    it('Backspace takes the last code point out of the field too, so the field and the PC stay equal', async () => {
      type(SENTINEL + 'a😀');
      await flush();
      fixture.componentInstance.press('BACKSPACE');
      await flush();
      expect(field.value).toBe(SENTINEL + 'a');
      type(SENTINEL + 'ab');
      expect(store.sendText).toHaveBeenLastCalledWith('b');
    });

    it('Enter and Tab start the field over', async () => {
      type(SENTINEL + 'abc');
      fixture.componentInstance.press('ENTER');
      expect(field.value).toBe(SENTINEL);
      type(SENTINEL + 'x');
      await flush();
      await flush();
      expect(store.sendText).toHaveBeenLastCalledWith('x');
    });

    it('carry what is armed and let it go', () => {
      TestBed.inject(PcArmed).toggle('SHIFT');
      fixture.componentInstance.press('TAB');
      expect(store.sendKey).toHaveBeenCalledExactlyOnceWith('TAB', ['SHIFT']);
      expect(TestBed.inject(PcArmed).armed().size).toBe(0);
    });

    it('send nothing, and spend nothing armed, with the PC away', () => {
      store.phase.set('offline');
      TestBed.inject(PcArmed).toggle('CTRL');
      fixture.componentInstance.press('ENTER');
      expect(store.sendKey).not.toHaveBeenCalled();
      expect(TestBed.inject(PcArmed).has('CTRL')).toBe(true);
    });
  });

  describe('failures', () => {
    it('an uncertain failure warns that part of the text may not have arrived, and restarts the field', async () => {
      store.sendText.mockResolvedValueOnce({
        kind: 'timeout',
        message: 'O PC não respondeu a tempo.',
      });
      type(SENTINEL + 'abc');
      await flush();
      // O motivo ("não respondeu a tempo") já está no aviso de falha da tela; aqui entra o que ele não diz.
      expect(notices).toEqual(['Parte do texto pode não ter chegado.']);
      expect(field.value).toBe(SENTINEL);
      // A próxima digitação parte do que o PC tem: nenhum texto é devolvido ao campo.
      type(SENTINEL + 'z');
      expect(store.sendText).toHaveBeenLastCalledWith('z');
    });

    it('a failure the screen already shows (the reason) is not shown twice', async () => {
      store.sendText.mockResolvedValueOnce({ kind: 'forbidden', message: 'Sem permissão.' });
      type(SENTINEL + 'abc');
      await flush();
      expect(notices).toEqual([]);
      expect(field.value).toBe(SENTINEL);
    });

    it('a failure the store did not note (the PC went away) is shown here', async () => {
      store.sendText.mockResolvedValueOnce({ kind: 'offline', message: 'O PC está desconectado.' });
      type(SENTINEL + 'abc');
      await flush();
      expect(notices).toEqual(['O PC está desconectado.']);
    });

    it('a cancelled request says the text was not sent', async () => {
      store.sendText.mockResolvedValueOnce({ kind: 'cancelled', message: '' });
      type(SENTINEL + 'abc');
      await flush();
      expect(notices).toEqual(['O texto não foi enviado.']);
    });

    it('what waited behind the failed request is dropped, not typed after it', async () => {
      let fail!: () => void;
      store.sendText.mockImplementationOnce(
        () =>
          new Promise((resolve) => (fail = () => resolve({ kind: 'timeout', message: 'Tempo.' }))),
      );
      type(SENTINEL + 'a');
      type(SENTINEL + 'ab');
      type(SENTINEL + 'abc');
      fail();
      await flush();
      expect(store.sendText.mock.calls).toEqual([['a']]);
    });
  });

  it('refills the padding in silence once it has been used up', async () => {
    type('');
    await flush();
    expect(store.sendKey.mock.calls.filter(([key]) => key === 'BACKSPACE')).toHaveLength(6);
    expect(field.value).toBe(SENTINEL);
  });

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

  it('tells when the keyboard mode turns on and off', () => {
    fixture.componentInstance.open();
    fixture.componentInstance.open();
    fixture.componentInstance.close();
    fixture.componentInstance.close();
    expect(typingStates).toEqual([true, false]);
  });

  it('a screen key takes the focus away, and restore brings it back while the keyboard mode is on', () => {
    fixture.componentInstance.open();
    // O toque nas teclas da tela avisa antes de o foco sair.
    fixture.componentInstance.holdFocus();
    field.blur();
    expect(fixture.componentInstance.focused).toBe(false);
    // A perda do foco não desliga o modo: o teclado do celular segue sendo o que a pessoa quer.
    expect(typingStates).toEqual([true]);
    fixture.componentInstance.restore();
    expect(document.activeElement).toBe(field);
  });

  it('restore does nothing once the keyboard was closed on purpose', () => {
    fixture.componentInstance.open();
    fixture.componentInstance.close();
    fixture.componentInstance.restore();
    expect(document.activeElement).not.toBe(field);
  });

  it('losing the PC ends the keyboard mode', () => {
    fixture.componentInstance.open();
    fixture.componentRef.setInput('disabled', true);
    fixture.detectChanges();
    expect(typingStates).toEqual([true, false]);
  });

  it('open focuses the field and close lets go of it', () => {
    expect(fixture.componentInstance.focused).toBe(false);
    fixture.componentInstance.open();
    expect(document.activeElement).toBe(field);
    fixture.componentInstance.close();
    expect(document.activeElement).not.toBe(field);
  });

  it('counts what is still waiting, for the key repeat to hold back', () => {
    store.sendKey.mockReturnValue(new Promise(() => undefined));
    fixture.componentInstance.press('BACKSPACE');
    fixture.componentInstance.press('BACKSPACE');
    expect(fixture.componentInstance.pending).toBe(2);
  });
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

  describe('a failed key with a text behind it', () => {
    it('restarts the field and says the text was not sent', async () => {
      store.sendKey.mockResolvedValueOnce({ kind: 'timeout', message: 'Tempo.' });
      fixture.componentInstance.press('ENTER');
      type(SENTINEL + 'oi');
      await flush();
      expect(notices).toEqual(['O texto não foi enviado.']);
      expect(field.value).toBe(SENTINEL);
      expect(store.sendText).not.toHaveBeenCalled();
      // O campo recomeçou do que o PC tem: o próximo texto sai inteiro, sem apagar nada.
      type(SENTINEL + 'z');
      expect(store.sendText).toHaveBeenCalledExactlyOnceWith('z');
    });

    it('a failed key with no text behind it leaves the field and the notice to the failure alone', async () => {
      store.sendKey.mockResolvedValueOnce({ kind: 'timeout', message: 'Tempo.' });
      type(SENTINEL + 'ab');
      await flush();
      fixture.componentInstance.press('ENTER');
      await flush();
      expect(notices).toEqual([]);
    });
  });

  describe('the keyboard mode follows the system', () => {
    it('text left in the field after the mode ends does not hold updates: it already reached the PC', async () => {
      TestBed.inject(LiveScreenWork).start();
      const unsaved = TestBed.inject(UnsavedWork);
      fixture.componentInstance.open();
      type(SENTINEL + 'abc');
      field.blur();
      expect(fixture.componentInstance.active).toBe(false);
      expect(store.sendText).toHaveBeenCalledWith('abc');
      await flush();
      expect(unsaved.reasons()).not.toContain('live');
    });

    it('a blur that is not a touch on the screen keys (Done on iOS) ends the mode', () => {
      fixture.componentInstance.open();
      expect(fixture.componentInstance.active).toBe(true);
      field.blur();
      expect(fixture.componentInstance.active).toBe(false);
      expect(typingStates).toEqual([true, false]);
      // O botão do teclado volta ao normal e uma tecla da tela não o reabre.
      fixture.componentInstance.restore();
      expect(document.activeElement).not.toBe(field);
    });

    it('a blur right after a touch on the screen keys does not', () => {
      fixture.componentInstance.open();
      fixture.componentInstance.holdFocus();
      field.blur();
      expect(fixture.componentInstance.active).toBe(true);
      fixture.componentInstance.restore();
      expect(document.activeElement).toBe(field);
    });

    it('Esc asks to leave the field and sends nothing; the mode lasts until the focus leaves the keys', () => {
      const asked = vi.fn();
      fixture.componentInstance.escaped.subscribe(asked);
      fixture.componentInstance.open();
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(asked).toHaveBeenCalledOnce();
      expect(store.sendKey).not.toHaveBeenCalled();

      fixture.componentInstance.handOver(() => field.blur());
      expect(fixture.componentInstance.active).toBe(true);
      // Using a key does not pull the focus back to the field, where Tab would go to the PC.
      fixture.componentInstance.restore();
      expect(document.activeElement).not.toBe(field);

      fixture.componentInstance.leaveKeys();
      expect(fixture.componentInstance.active).toBe(false);
      expect(typingStates).toEqual([true, false]);
    });

    describe('the hold lasts as long as the touch', () => {
      beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
      afterEach(() => vi.useRealTimers());

      it('a long hold (Backspace held down for half a minute) never closes the keyboard', () => {
        fixture.componentInstance.open();
        fixture.componentInstance.holdFocus();
        vi.advanceTimersByTime(30_000);
        field.blur();
        expect(fixture.componentInstance.active).toBe(true);
        fixture.componentInstance.restore();
        expect(document.activeElement).toBe(field);
      });

      it('after the finger lifts, a blur is the system again', () => {
        fixture.componentInstance.open();
        fixture.componentInstance.holdFocus();
        window.dispatchEvent(new Event('pointerup'));
        vi.advanceTimersByTime(1);
        field.blur();
        expect(fixture.componentInstance.active).toBe(false);
      });

      it('a cancelled touch ends it too', () => {
        fixture.componentInstance.open();
        fixture.componentInstance.holdFocus();
        window.dispatchEvent(new Event('pointercancel'));
        vi.advanceTimersByTime(1);
        field.blur();
        expect(fixture.componentInstance.active).toBe(false);
      });

      it('the click that follows the lift still finds the hold, so it can give the focus back', () => {
        fixture.componentInstance.open();
        fixture.componentInstance.holdFocus();
        field.blur();
        window.dispatchEvent(new Event('pointerup'));
        // O clique vem na mesma tarefa, antes de o fim do toque valer.
        fixture.componentInstance.restore();
        expect(document.activeElement).toBe(field);
        expect(fixture.componentInstance.active).toBe(true);
      });

      it('the click is the end of the touch: a blur right after it is the system', () => {
        fixture.componentInstance.open();
        fixture.componentInstance.holdFocus();
        fixture.componentInstance.restore();
        field.blur();
        expect(fixture.componentInstance.active).toBe(false);
      });

      it('leaving the screen drops the hold and the listeners', () => {
        fixture.componentInstance.open();
        fixture.componentInstance.holdFocus();
        fixture.destroy();
        window.dispatchEvent(new Event('pointerup'));
        vi.advanceTimersByTime(1);
        expect(typingStates).toEqual([true]);
      });
    });

    it('the window growing back after the keyboard shrank it (Back on Android) ends the mode', () => {
      const listeners: (() => void)[] = [];
      const viewport = {
        height: 800,
        addEventListener: (_: string, listener: () => void) => listeners.push(listener),
        removeEventListener: () => undefined,
      };
      Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
      const second = TestBed.createComponent(PcLiveKeyboard);
      second.detectChanges();
      const states: boolean[] = [];
      second.componentInstance.typing.subscribe((state) => states.push(state));
      second.componentInstance.open();
      viewport.height = 450;
      listeners.forEach((listener) => listener());
      expect(second.componentInstance.active).toBe(true);
      viewport.height = 800;
      listeners.forEach((listener) => listener());
      expect(second.componentInstance.active).toBe(false);
      expect(states).toEqual([true, false]);
      second.destroy();
      Reflect.deleteProperty(window, 'visualViewport');
    });

    it('a window that never shrank does not end the mode (the keyboard overlays it)', () => {
      const listeners: (() => void)[] = [];
      const viewport = {
        height: 800,
        addEventListener: (_: string, listener: () => void) => listeners.push(listener),
        removeEventListener: () => undefined,
      };
      Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
      const second = TestBed.createComponent(PcLiveKeyboard);
      second.detectChanges();
      second.componentInstance.open();
      listeners.forEach((listener) => listener());
      expect(second.componentInstance.active).toBe(true);
      second.destroy();
      Reflect.deleteProperty(window, 'visualViewport');
    });
  });

  describe('after anything that changes the PC text from outside the field', () => {
    it.each(['ENTER', 'TAB'] as const)('%s restarts the field', (name) => {
      type(SENTINEL + 'abc');
      fixture.componentInstance.press(name);
      expect(field.value).toBe(SENTINEL);
    });

    it('a screen key with a modifier restarts the field (Ctrl+Z, Alt+Tab)', () => {
      type(SENTINEL + 'abc');
      TestBed.inject(PcArmed).toggle('CTRL');
      fixture.componentInstance.press('Z');
      expect(field.value).toBe(SENTINEL);
      type(SENTINEL + 'abc');
      fixture.componentInstance.press('TAB', ['ALT']);
      expect(field.value).toBe(SENTINEL);
    });

    it('a letter typed with a key armed (Ctrl+A, Ctrl+V) restarts the field too', async () => {
      type(SENTINEL + 'abc');
      await flush();
      TestBed.inject(PcArmed).toggle('CTRL');
      type(SENTINEL + 'abca');
      expect(store.sendKey).toHaveBeenLastCalledWith('A', ['CTRL']);
      expect(field.value).toBe(SENTINEL);
    });

    it('a shortcut from the grid or the sheet restarts it', () => {
      type(SENTINEL + 'abc');
      TestBed.inject(PcInput).shortcut('V', ['CTRL']);
      expect(field.value).toBe(SENTINEL);
      type(SENTINEL + 'abc');
      TestBed.inject(PcInput).shortcut('F5', []);
      expect(field.value).toBe(SENTINEL);
    });

    it('a plain screen key that does not touch the text leaves the field alone', () => {
      type(SENTINEL + 'abc');
      fixture.componentInstance.press('F5');
      expect(field.value).toBe(SENTINEL + 'abc');
    });
  });

  describe('Backspace of the phone keyboard is the key of the bar', () => {
    const backspaceAtStart = () => {
      field.setSelectionRange(0, 0);
      return key('Backspace');
    };

    it('with a key armed it goes out with the modifier and restarts the field', async () => {
      type(SENTINEL + 'abc');
      await flush();
      TestBed.inject(PcArmed).toggle('CTRL');
      field.setSelectionRange(0, 0);
      key('Backspace');
      expect(store.sendKey).toHaveBeenCalledExactlyOnceWith('BACKSPACE', ['CTRL']);
      expect(field.value).toBe(SENTINEL);
      expect(TestBed.inject(PcArmed).armed().size).toBe(0);
    });

    it('deleting a typed letter with a key armed (caret inside the text) is the same key, not text', async () => {
      type(SENTINEL + 'abc');
      await flush();
      store.sendKey.mockClear();
      TestBed.inject(PcArmed).toggle('CTRL');
      type(SENTINEL + 'ab');
      expect(store.sendKey).toHaveBeenCalledExactlyOnceWith('BACKSPACE', ['CTRL']);
      expect(field.value).toBe(SENTINEL);
    });

    it('goes out with no modifier when none is armed', () => {
      backspaceAtStart();
      expect(store.sendKey).toHaveBeenCalledExactlyOnceWith('BACKSPACE', []);
    });

    it('holding it on an empty field stops adding keys while two are unanswered, like the bar', () => {
      store.sendKey.mockReturnValue(new Promise(() => undefined));
      field.setSelectionRange(0, 0);
      key('Backspace');
      key('Backspace', { repeat: true });
      key('Backspace', { repeat: true });
      key('Backspace', { repeat: true });
      // Uma em voo e uma na fila: o resto das repetições pulou a rodada.
      expect(fixture.componentInstance.pending).toBe(2);
    });

    it('a deliberate second tap is not held back by the cap', () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        store.sendKey.mockReturnValue(new Promise(() => undefined));
        field.setSelectionRange(0, 0);
        key('Backspace');
        vi.advanceTimersByTime(300);
        key('Backspace');
        vi.advanceTimersByTime(300);
        key('Backspace');
        expect(fixture.componentInstance.pending).toBe(3);
      } finally {
        vi.useRealTimers();
      }
    });

    it('the repeat through beforeinput (mobile) uses the same cap', () => {
      store.sendKey.mockReturnValue(new Promise(() => undefined));
      field.setSelectionRange(0, 0);
      const before = () => {
        const event = new Event('beforeinput', { bubbles: true, cancelable: true });
        Object.assign(event, { inputType: 'deleteContentBackward' });
        field.dispatchEvent(event);
      };
      before();
      before();
      before();
      before();
      expect(fixture.componentInstance.pending).toBe(2);
    });
  });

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

  describe('the paste button of the line', () => {
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const readText = vi.fn<() => Promise<string>>();
    const button = () => fixture.nativeElement.querySelector('.echo-paste') as HTMLButtonElement;
    function open(clipboard: unknown): void {
      Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
      fixture.destroy();
      fixture = TestBed.createComponent(PcLiveKeyboard);
      fixture.componentInstance.failed.subscribe((message) => notices.push(message));
      fixture.detectChanges();
      field = fixture.nativeElement.querySelector('textarea');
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

describe('PcLiveKeyboard: rotation and composition', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<PcLiveKeyboard>>;
  let field: HTMLTextAreaElement;
  const listeners: (() => void)[] = [];
  const viewport = {
    height: 800,
    addEventListener: (_: string, listener: () => void) => listeners.push(listener),
    removeEventListener: (_: string, listener: () => void) => {
      const at = listeners.indexOf(listener);
      if (at >= 0) listeners.splice(at, 1);
    },
  };
  const resizeViewport = (height: number) => {
    viewport.height = height;
    [...listeners].forEach((listener) => listener());
  };
  const setWindow = (width: number, height: number) => {
    Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
  };
  // No jsdom, `innerWidth`/`innerHeight` são accessors próprios do window (não há herança de protótipo): apagá-los no
  // fim, como era feito, deixava `window.innerHeight` undefined para todo spec seguinte no mesmo worker — e `npm test`
  // roda sem isolamento. Guarda-se o descritor original e ele é devolvido, não apagado.
  const windowKeys = ['innerWidth', 'innerHeight', 'visualViewport'] as const;
  let savedWindow: [string, PropertyDescriptor | undefined][] = [];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    localStorage.clear();
    listeners.length = 0;
    viewport.height = 800;
    savedWindow = windowKeys.map((key) => [key, Object.getOwnPropertyDescriptor(window, key)]);
    setWindow(400, 800);
    Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
    store = createFakePcStore();
    TestBed.configureTestingModule({ providers: [{ provide: PcStore, useValue: store }] });
    fixture = TestBed.createComponent(PcLiveKeyboard);
    fixture.detectChanges();
    field = fixture.nativeElement.querySelector('textarea');
  });
  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
    for (const [key, descriptor] of savedWindow) {
      if (descriptor) Object.defineProperty(window, key, descriptor);
      else Reflect.deleteProperty(window, key);
    }
  });

  describe('the height without the keyboard follows the device when it turns', () => {
    it('after a turn (width changes), the keyboard that opens and closes at the new height is still noticed', () => {
      // Em pé: 800 de altura. De lado: 400, e o teclado cobre metade.
      setWindow(800, 400);
      resizeViewport(400);
      window.dispatchEvent(new Event('resize'));
      fixture.componentInstance.open();
      resizeViewport(180);
      expect(fixture.componentInstance.active).toBe(true);
      resizeViewport(400);
      expect(fixture.componentInstance.active).toBe(false);
    });

    it('turning with the keyboard open does not end the mode by itself', () => {
      fixture.componentInstance.open();
      resizeViewport(450);
      expect(fixture.componentInstance.active).toBe(true);
      // De lado, com o teclado ainda aberto: o navegador já informa as medidas novas.
      setWindow(800, 400);
      window.dispatchEvent(new Event('resize'));
      resizeViewport(200);
      expect(fixture.componentInstance.active).toBe(true);
    });

    it('turning with the keyboard open and then the keyboard closing at the new size is noticed', () => {
      fixture.componentInstance.open();
      resizeViewport(450);
      setWindow(800, 400);
      window.dispatchEvent(new Event('resize'));
      resizeViewport(200);
      // O teclado fecha: a janela volta aos 400 do novo tamanho cheio.
      resizeViewport(400);
      expect(fixture.componentInstance.active).toBe(false);
    });

    it('orientationchange recalibrates after the browser settles', () => {
      setWindow(800, 400);
      viewport.height = 400;
      window.dispatchEvent(new Event('orientationchange'));
      // Antes de assentar a base ainda é a de antes.
      vi.advanceTimersByTime(400);
      fixture.componentInstance.open();
      resizeViewport(180);
      resizeViewport(400);
      expect(fixture.componentInstance.active).toBe(false);
    });

    it('a window that only changes height (the keyboard of Android) is not a turn', () => {
      fixture.componentInstance.open();
      setWindow(400, 450);
      window.dispatchEvent(new Event('resize'));
      resizeViewport(450);
      expect(fixture.componentInstance.active).toBe(true);
      resizeViewport(800);
      expect(fixture.componentInstance.active).toBe(false);
    });

    it('stops listening to the window when the screen goes away', () => {
      fixture.destroy();
      setWindow(800, 400);
      expect(() => {
        window.dispatchEvent(new Event('resize'));
        window.dispatchEvent(new Event('orientationchange'));
        vi.advanceTimersByTime(500);
      }).not.toThrow();
    });
  });

  describe('restarting the field while a word is being composed', () => {
    const composing = () => field.dispatchEvent(new Event('compositionstart'));
    const composed = () => field.dispatchEvent(new Event('compositionend'));

    it('waits for the end of the composition', () => {
      field.value = SENTINEL + 'ol';
      composing();
      fixture.componentInstance.press('ENTER');
      // Recomeçar agora estragaria a palavra que o teclado está montando.
      expect(field.value).toBe(SENTINEL + 'ol');
      composed();
      vi.advanceTimersByTime(1);
      expect(field.value).toBe(SENTINEL);
    });

    it('a shortcut from outside the field also waits', () => {
      field.value = SENTINEL + 'ol';
      composing();
      TestBed.inject(PcInput).shortcut('V', ['CTRL']);
      expect(field.value).toBe(SENTINEL + 'ol');
      composed();
      vi.advanceTimersByTime(1);
      expect(field.value).toBe(SENTINEL);
    });

    it('discards the final input that arrives after composition ends before a pending restart', async () => {
      composing();
      fixture.componentInstance.press('TAB');
      composed();
      field.value = SENTINEL + 'oi';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      for (let round = 0; round < 8; round++) await Promise.resolve();
      expect(store.sendText).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(field.value).toBe(SENTINEL);
    });

    it('nothing is restarted at the end of a composition when nothing was asked', () => {
      composing();
      field.value = SENTINEL + 'ola';
      composed();
      vi.advanceTimersByTime(10);
      expect(field.value).toBe(SENTINEL + 'ola');
    });

    it('outside a composition the restart is at once', () => {
      field.value = SENTINEL + 'ola';
      fixture.componentInstance.press('ENTER');
      expect(field.value).toBe(SENTINEL);
    });
  });
});

describe('PcLiveKeyboard: the line follows the area it floats over', () => {
  /** A `ResizeObserver` the test fires by hand. */
  class FakeResizeObserver {
    static live = new Set<FakeResizeObserver>();
    readonly targets: Element[] = [];
    constructor(private readonly callback: () => void) {}
    observe(target: Element) {
      this.targets.push(target);
      FakeResizeObserver.live.add(this);
    }
    disconnect() {
      FakeResizeObserver.live.delete(this);
    }
    static resized() {
      for (const observer of FakeResizeObserver.live) observer.callback();
    }
  }

  const windowKeys = ['innerHeight', 'visualViewport'] as const;
  let originals: (PropertyDescriptor | undefined)[];
  let fixture: ReturnType<typeof TestBed.createComponent<PcLiveKeyboard>>;
  let area: HTMLElement;
  let areaBottom: number;
  let viewport: EventTarget & { height: number; offsetTop: number };

  const setWindow = (height: number) =>
    Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
  const covered = () =>
    fixture.nativeElement.querySelector('.keys-back').style.getPropertyValue('--covered');
  const create = (floating: boolean) => {
    fixture = TestBed.createComponent(PcLiveKeyboard);
    fixture.componentRef.setInput('floating', floating);
    fixture.componentRef.setInput('keysArrow', true);
    fixture.detectChanges();
    const field = fixture.nativeElement.querySelector('textarea');
    Object.defineProperty(field, 'offsetParent', { get: () => area });
    fixture.componentInstance.open();
    fixture.detectChanges();
  };

  beforeEach(() => {
    originals = windowKeys.map((key) => Object.getOwnPropertyDescriptor(window, key));
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    FakeResizeObserver.live.clear();
    viewport = Object.assign(new EventTarget(), { height: 740, offsetTop: 0 });
    Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
    setWindow(740);
    areaBottom = 732;
    area = document.createElement('div');
    area.getBoundingClientRect = () => ({ bottom: areaBottom }) as DOMRect;
    TestBed.configureTestingModule({
      providers: [{ provide: PcStore, useValue: createFakePcStore() }],
    });
  });

  afterEach(() => {
    fixture.destroy();
    vi.unstubAllGlobals();
    windowKeys.forEach((key, index) => {
      const original = originals[index];
      if (original) Object.defineProperty(window, key, original);
      else Reflect.deleteProperty(window, key);
    });
  });

  it('is measured again when the area takes its new height, with no key typed (the window shrinks)', () => {
    create(true);
    setWindow(420);
    viewport.height = 420;
    viewport.dispatchEvent(new Event('resize'));
    fixture.detectChanges();
    // The page takes its new height only in the next frame: until then the area runs under the keyboard.
    expect(covered()).toBe('312px');
    areaBottom = 412;
    FakeResizeObserver.resized();
    // Already on the page: the browser paints right after this.
    expect(covered()).toBe('0px');
  });

  it('still counts what the keyboard covers of an area that did not shrink enough (the window stays tall)', () => {
    create(true);
    viewport.height = 420;
    viewport.dispatchEvent(new Event('resize'));
    fixture.detectChanges();
    expect(covered()).toBe('312px');
    areaBottom = 500;
    FakeResizeObserver.resized();
    expect(covered()).toBe('80px');
  });

  it('watches the area only while typing over it, and stops with the component', () => {
    create(true);
    expect([...FakeResizeObserver.live].flatMap(({ targets }) => targets)).toEqual([area]);
    fixture.componentInstance.close();
    fixture.detectChanges();
    expect(FakeResizeObserver.live.size).toBe(0);
    fixture.componentInstance.open();
    fixture.detectChanges();
    expect(FakeResizeObserver.live.size).toBe(1);
    fixture.destroy();
    expect(FakeResizeObserver.live.size).toBe(0);
  });

  it('watches nothing on the Mouse, where the line is a row of the page', () => {
    create(false);
    expect(FakeResizeObserver.live.size).toBe(0);
  });
});
