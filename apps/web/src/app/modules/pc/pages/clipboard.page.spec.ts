import { signal } from '@angular/core';
import { DeferBlockState, TestBed } from '@angular/core/testing';
import { PcChoice } from '../../../core/direct/pc-choice';
import { SessionState } from '../../../core/session/session-state';
import { CANCELLED } from '../data/pc-failure';
import { PcFiles } from '../data/pc-files';
import { createFakePcFiles } from '../data/pc-files-test-kit';
import { PcStore } from '../data/pc-store';
import { FAILURE, FakePcStore, createFakePcStore } from '../pc-test-kit';
import { PcFilesLeave } from '../ui/pc-files-leave';
import { ClipboardPage } from './clipboard.page';

describe('ClipboardPage', () => {
  const accountId = signal('account-a');
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<ClipboardPage>>;
  let root: HTMLElement;

  const button = (action: string) =>
    root.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`)!;
  const draft = () => root.querySelectorAll<HTMLTextAreaElement>('textarea:not([readonly])')[0];
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  function type(text: string): void {
    draft().value = text;
    draft().dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  beforeEach(() => {
    store = createFakePcStore();
    store.capabilities.set(['pc.clipboard.v1', 'pc.clipboard.read.v1']);
    sessionStorage.clear();
    localStorage.clear();
    accountId.set('account-a');
    TestBed.configureTestingModule({
      providers: [
        { provide: PcStore, useValue: store },
        { provide: SessionState, useValue: { accountId } },
        { provide: PcFiles, useValue: createFakePcFiles() },
        { provide: PcFilesLeave, useValue: {} },
      ],
    });
    fixture = TestBed.createComponent(ClipboardPage);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });

  afterEach(() => fixture.destroy());

  it('tells to update the agent of a PC that did not declare it, and offers nothing', () => {
    store.capabilities.set([]);
    fixture.detectChanges();
    expect(root.textContent).toContain('Atualize o agente do PC');
    expect(root.querySelector('button')).toBeNull();
  });

  it('reads the PC clipboard with one clearly labeled tap', async () => {
    expect(store.readClipboard).not.toHaveBeenCalled();
    store.readClipboard.mockResolvedValueOnce({ ok: true, value: 'texto do PC' });
    expect(button('read').textContent?.trim()).toBe('Ler do PC');
    button('read').click();
    await settle();
    expect(store.readClipboard).toHaveBeenCalledOnce();
    expect(root.querySelector<HTMLTextAreaElement>('textarea[readonly]')?.value).toBe(
      'texto do PC',
    );
  });

  it('shows when PC clipboard reading is unavailable and still allows pasting text', () => {
    store.capabilities.set(['pc.clipboard.v1']);
    type('texto');
    expect(button('read')).toBeNull();
    expect(root.textContent).toContain(
      'A leitura da área de transferência do PC está indisponível.',
    );
    expect(button('paste').disabled).toBe(false);
    expect(store.readClipboard).not.toHaveBeenCalled();
  });

  it('has one text card, with pasting and reading side by side under the box', () => {
    expect([...root.querySelectorAll('h2')].map((title) => title.textContent?.trim())).toEqual([
      'Texto',
    ]);
    expect(draft().getAttribute('aria-label')).toBe('Texto para a área de transferência do PC');
    expect(button('paste').parentElement).toBe(button('read').parentElement);
    expect(
      draft().compareDocumentPosition(button('paste')) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('says nothing about files on a PC that does not declare them, and loads their card on one that does', async () => {
    const card = () => root.querySelector('app-pc-files-section');
    expect(card()).toBeNull();
    expect(root.textContent).not.toMatch(/arquivo/i);

    store.capabilities.update((all) => [...all, 'pc.files.v1']);
    fixture.detectChanges();
    const [block] = await fixture.getDeferBlocks();
    await block.render(DeferBlockState.Complete);
    expect(card()?.querySelector('h2')?.textContent?.trim()).toBe('Arquivos');
  });

  it('says when the PC has no text copied', async () => {
    store.readClipboard.mockResolvedValueOnce({ ok: true, value: '' });
    button('read').click();
    await settle();
    expect(root.querySelector('textarea[readonly]')).toBeNull();
    expect(root.textContent).toContain('não tem texto');
  });

  it('forgets the text on "Limpar"', async () => {
    store.readClipboard.mockResolvedValueOnce({ ok: true, value: 'senha' });
    button('read').click();
    await settle();
    button('forget').click();
    fixture.detectChanges();
    expect(root.querySelector('textarea[readonly]')).toBeNull();
    expect(root.textContent).not.toContain('senha');
  });

  it('copies the text into this device', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    store.readClipboard.mockResolvedValueOnce({ ok: true, value: 'texto do PC' });
    button('read').click();
    await settle();
    expect(writeText).not.toHaveBeenCalled();
    expect(button('copy').textContent?.trim()).toBe('Copiar Neste Aparelho');
    button('copy').click();
    await settle();
    expect(writeText).toHaveBeenCalledExactlyOnceWith('texto do PC');
    expect(root.querySelector('[role="status"]')?.textContent).toContain(
      'Copiado para a área de transferência deste aparelho.',
    );
  });

  it('a copy the browser refuses does not leave the notice of the one before', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    store.readClipboard.mockResolvedValueOnce({ ok: true, value: 'texto do PC' });
    button('read').click();
    await settle();
    button('copy').click();
    await settle();
    expect(root.querySelector('.ui-notice[role="status"]')).not.toBeNull();
    writeText.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
    button('copy').click();
    await settle();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('não deixou copiar');
    expect(root.querySelector('.ui-notice[role="status"]')).toBeNull();
  });

  it('shows the failure of a read', async () => {
    store.readClipboard.mockResolvedValueOnce({ ok: false, failure: FAILURE });
    button('read').click();
    await settle();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('O PC está desconectado.');
  });

  it('has no button that only leaves the text on the PC', () => {
    expect(root.querySelector('[data-action="write"]')).toBeNull();
    expect(root.textContent).not.toContain('Enviar ao PC');
  });

  it('pastes the text of the box on the PC, without reading the phone, and clears the box', async () => {
    expect(button('paste').disabled).toBe(true);
    type('para colar\nno PC');
    expect(button('paste').disabled).toBe(false);
    expect(button('paste').textContent?.trim()).toBe('Colar no PC');
    button('paste').click();
    await settle();
    expect(store.writeClipboard).toHaveBeenCalledExactlyOnceWith('para colar\r\nno PC');
    expect(store.sendKey.mock.calls).toEqual([['V', ['CTRL']]]);
    expect(draft().value).toBe('');
    const notice = root.querySelector('[role="status"]')?.textContent;
    expect(notice).toContain('O texto já está no PC. Se não apareceu, é só colar lá.');
  });

  it('text typed while the send is on its way stays in the field', async () => {
    let answer!: (failure: null) => void;
    store.writeClipboard.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    type('first\nline');
    button('paste').click();
    type('first\nline and more');
    answer(null);
    await settle();
    expect(draft().value).toBe('first\nline and more');
  });

  it('keeps the text and shows the failure when the PC refused it', async () => {
    store.writeClipboard.mockResolvedValueOnce(FAILURE);
    type('texto\nlongo');
    button('paste').click();
    await settle();
    expect(draft().value).toBe('texto\nlongo');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('O PC está desconectado.');
  });

  it('never sends a text outside the contract', () => {
    type('a\u0000b');
    expect(button('paste').disabled).toBe(true);
  });

  it('is all disabled while the PC is not connected', () => {
    store.phase.set('offline');
    type('texto');
    expect(button('read').disabled).toBe(true);
    expect(button('paste').disabled).toBe(true);
  });

  describe('text shared from another app', () => {
    /** The record the share page writes (`modules/videos/pending-share-storage.ts`): one module never imports another. */
    const KEY = 'uniover.pc.pending_text';

    function render(record: object): void {
      sessionStorage.setItem(
        KEY,
        JSON.stringify({ accountId: 'account-a', cut: false, timestamp: Date.now(), ...record }),
      );
      reopen();
    }
    function reopen(): void {
      fixture.destroy();
      fixture = TestBed.createComponent(ClipboardPage);
      fixture.detectChanges();
      root = fixture.nativeElement;
    }
    const alert = () => root.querySelector('[role="alert"]')?.textContent;

    it('fills the box once and sends nothing before a tap', async () => {
      render({ text: 'texto\ndo celular' });
      await settle();
      expect(draft().value).toBe('texto\ndo celular');
      expect(sessionStorage.getItem(KEY)).toBeNull();
      expect(store.writeClipboard).not.toHaveBeenCalled();
      expect(alert()).toBeUndefined();

      button('paste').click();
      await settle();
      expect(store.writeClipboard).toHaveBeenCalledExactlyOnceWith('texto\r\ndo celular');

      reopen();
      expect(draft().value).toBe('');
    });

    it('says that a text over the limit was cut', () => {
      render({ text: 'a'.repeat(5000), cut: true });
      expect(draft().value).toHaveLength(5000);
      expect(alert()).toContain('é grande demais');
      expect(alert()).toContain('só o começo');
      expect(button('paste').disabled).toBe(false);
      expect(store.writeClipboard).not.toHaveBeenCalled();
    });

    it('blocks a text with control characters and says why', () => {
      render({ text: 'a\u0000b' });
      expect(button('paste').disabled).toBe(true);
      expect(alert()).toContain('caracteres não aceitos');
    });

    it('drops the text of another account', () => {
      render({ text: 'texto', accountId: 'account-b' });
      expect(draft().value).toBe('');
      expect(sessionStorage.getItem(KEY)).toBeNull();
    });
  });

  describe('pasting from the phone', () => {
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const readText = vi.fn<() => Promise<string>>();

    function render(clipboard: unknown): void {
      Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
      fixture.destroy();
      fixture = TestBed.createComponent(ClipboardPage);
      fixture.detectChanges();
      root = fixture.nativeElement;
    }
    const paste = async () => {
      button('paste').click();
      await settle();
    };

    beforeEach(() => readText.mockReset());
    afterEach(() => {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
    });

    it('pastes from the phone clipboard and sends it to the PC', async () => {
      readText.mockResolvedValueOnce('uma\nduas');
      render({ readText });
      expect(readText).not.toHaveBeenCalled();
      expect(button('paste').textContent?.trim()).toBe('Colar no PC');
      await paste();
      expect(store.writeClipboard).toHaveBeenCalledExactlyOnceWith('uma\r\nduas');
      expect(draft().value).toBe('');
    });

    it('one tap writes the text and then sends the paste keys, and never claims it was pasted', async () => {
      readText.mockResolvedValueOnce('colado\naqui');
      render({ readText });
      await paste();
      expect(store.sendKey.mock.calls).toEqual([['V', ['CTRL']]]);
      expect(store.writeClipboard.mock.invocationCallOrder[0]).toBeLessThan(
        store.sendKey.mock.invocationCallOrder[0],
      );
      const notice = root.querySelector('[role="status"]')?.textContent;
      expect(notice).toContain('O texto já está no PC. Se não apareceu, é só colar lá.');
      expect(notice).not.toContain('Colado no PC');
    });

    it('types a text of one line, from the phone or from the box, and leaves the PC clipboard alone', async () => {
      readText.mockResolvedValueOnce('do celular');
      render({ readText });
      await paste();
      expect(store.sendText.mock.calls).toEqual([['do celular']]);
      expect(root.querySelector('[role="status"]')?.textContent).toContain('Enviado ao PC.');
      type('da caixa');
      await paste();
      expect(store.sendText.mock.calls).toEqual([['do celular'], ['da caixa']]);
      expect(draft().value).toBe('');
      expect(store.writeClipboard).not.toHaveBeenCalled();
      expect(store.sendKey).not.toHaveBeenCalled();
    });

    it('a typed text that failed stays in the box, without claiming that nothing went when a part did', async () => {
      store.sendText.mockResolvedValueOnce(FAILURE);
      render({ readText });
      type('a'.repeat(201));
      await paste();
      const alert = () => root.querySelector('[role="alert"]')?.textContent;
      expect(alert()).toContain('Nada foi enviado.');
      expect(draft().value).toHaveLength(201);

      store.sendText.mockResolvedValueOnce(null).mockResolvedValueOnce(FAILURE);
      await paste();
      expect(alert()).toContain('Confira no PC antes de tentar de novo.');
      expect(alert()).not.toContain('Nada foi enviado.');
      expect(draft().value).toHaveLength(201);
    });

    it('sends no paste keys when the text did not reach the PC', async () => {
      readText.mockResolvedValueOnce('colado\naqui');
      store.writeClipboard.mockResolvedValueOnce(FAILURE);
      render({ readText });
      await paste();
      expect(store.sendKey).not.toHaveBeenCalled();
      expect(store.sendText).not.toHaveBeenCalled();
    });

    it('says that the text is on the PC when only the paste keys failed', async () => {
      readText.mockResolvedValueOnce('colado\naqui');
      store.sendKey.mockResolvedValueOnce(FAILURE);
      render({ readText });
      await paste();
      const alert = root.querySelector('[role="alert"]')?.textContent;
      expect(alert).toContain('O PC está desconectado.');
      expect(alert).toContain('O texto já está no PC');
      expect(alert).not.toContain('Nada foi enviado.');
    });

    it('reads the phone inside the tap, before anything is awaited', () => {
      readText.mockReturnValueOnce(new Promise(() => undefined));
      render({ readText });
      button('paste').click();
      expect(readText).toHaveBeenCalledOnce();
    });

    describe('with the read still on its way', () => {
      let read!: (text: string | null) => void;
      const choose = (id: string) => TestBed.inject(PcChoice).choose({ id, name: id });
      const nothingSent = () => {
        expect(store.sendText).not.toHaveBeenCalled();
        expect(store.writeClipboard).not.toHaveBeenCalled();
        expect(store.sendKey).not.toHaveBeenCalled();
      };
      const nothingSaid = () => {
        expect(root.querySelector('[role="alert"]')).toBeNull();
        expect(root.querySelector('[role="status"]')).toBeNull();
        expect(draft().value).toBe('');
        expect(button('paste').disabled).toBe(false);
      };

      beforeEach(() => {
        readText.mockReturnValueOnce(
          new Promise((resolve, reject) => {
            read = (text) =>
              text === null ? reject(new DOMException('denied', 'NotAllowedError')) : resolve(text);
          }),
        );
        choose('pc-a');
        render({ readText });
        button('paste').click();
        fixture.detectChanges();
      });
      const answer = async (text: string | null) => {
        // The line of input takes the new account and PC before the phone answers.
        TestBed.tick();
        read(text);
        await settle();
        await settle();
      };

      it('sends the text when the account and the PC are still the same', async () => {
        await answer('do celular');
        expect(store.sendText.mock.calls).toEqual([['do celular']]);
      });

      it('sends and says nothing when the PC changes during the read', async () => {
        choose('pc-b');
        await answer('do celular');
        nothingSent();
        nothingSaid();
      });

      it('sends and says nothing when the account changes during the read', async () => {
        accountId.set('account-b');
        await answer('do celular');
        nothingSent();
        nothingSaid();
      });

      it('says nothing of a refused read when the PC changed meanwhile', async () => {
        choose('pc-b');
        await answer(null);
        nothingSent();
        nothingSaid();
      });

      it('sends nothing when the page is closed during the read', async () => {
        fixture.destroy();
        await answer('do celular');
        nothingSent();
      });
    });

    it('does not paste while a key is held on the PC', () => {
      render({ readText });
      store.heldKeys.set(['ALT']);
      fixture.detectChanges();
      expect(button('paste').disabled).toBe(true);
    });

    it('with a phone that cannot be read, pastes only what is in the box', async () => {
      render({});
      expect(button('paste').disabled).toBe(true);
      type('uma\nduas');
      await paste();
      expect(store.writeClipboard).toHaveBeenCalledExactlyOnceWith('uma\r\nduas');
    });

    it('sends nothing when the phone has no text copied', async () => {
      readText.mockResolvedValueOnce('');
      render({ readText });
      await paste();
      expect(store.writeClipboard).not.toHaveBeenCalled();
      expect(root.querySelector('[role="status"]')?.textContent).toContain('Nada copiado');
    });

    it('asks to paste by hand when the browser refuses the read', async () => {
      readText.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
      render({ readText });
      await paste();
      expect(store.writeClipboard).not.toHaveBeenCalled();
      expect(root.querySelector('[role="alert"]')?.textContent).toContain('Cole à mão');
      type('colado\naqui');
      expect(button('paste').disabled).toBe(false);
    });

    it('keeps a pasted text outside the contract in the box and says why', async () => {
      readText.mockResolvedValueOnce('a\u0000b');
      render({ readText });
      await paste();
      expect(store.writeClipboard).not.toHaveBeenCalled();
      expect(button('paste').disabled).toBe(true);
      expect(root.querySelector('[role="alert"]')?.textContent).toContain('não pode ser enviado');
    });

    it('sends the text of the box instead of what was copied on the phone', async () => {
      render({ readText });
      type('da\ncaixa');
      await paste();
      expect(readText).not.toHaveBeenCalled();
      expect(store.writeClipboard).toHaveBeenCalledExactlyOnceWith('da\r\ncaixa');
      expect(draft().value).toBe('');
    });

    it('keeps what was typed during the read when the copied text does not fit', async () => {
      let read!: (text: string) => void;
      readText.mockReturnValueOnce(new Promise((resolve) => (read = resolve)));
      render({ readText });
      button('paste').click();
      type('rascunho');
      read('a\u0000b');
      await settle();
      await settle();
      expect(store.writeClipboard).not.toHaveBeenCalled();
      expect(draft().value).toBe('rascunho');
      const alert = root.querySelector('[role="alert"]')?.textContent;
      expect(alert).toContain('não pode ser enviado');
      expect(alert).toContain('Nada foi enviado.');
    });

    it('keeps the text of the box when its send fails', async () => {
      store.writeClipboard.mockResolvedValueOnce(FAILURE);
      render({ readText });
      type('ras\ncunho');
      await paste();
      expect(draft().value).toBe('ras\ncunho');
      const alert = root.querySelector('[role="alert"]')?.textContent;
      expect(alert).toContain('O PC está desconectado.');
      expect(alert).toContain('Nada foi enviado.');
    });

    it('puts the pasted text in the empty box when the send fails', async () => {
      readText.mockResolvedValueOnce('colado\naqui');
      store.writeClipboard.mockResolvedValueOnce(FAILURE);
      render({ readText });
      await paste();
      expect(draft().value).toBe('colado\naqui');
      expect(button('paste').disabled).toBe(false);
      expect(root.querySelector('[role="alert"]')?.textContent).toContain(
        'O PC está desconectado.',
      );
    });

    for (const [kind, message] of [
      ['network', 'Sem conexão com o servidor.'],
      ['timeout', 'O PC não respondeu a tempo.'],
      ['unknown', 'Não deu certo. Tente de novo.'],
      ['failed', 'O PC não executou o comando.'],
    ] as const) {
      for (const typed of ['ras\ncunho', '']) {
        it(`does not claim that nothing was sent on a ${kind} failure, from the ${typed ? 'box' : 'phone'}`, async () => {
          if (!typed) readText.mockResolvedValueOnce('colado\naqui');
          store.writeClipboard.mockResolvedValueOnce({ kind, message });
          render({ readText });
          type(typed);
          await paste();
          const alert = root.querySelector('[role="alert"]')?.textContent;
          expect(alert).toContain(message);
          expect(alert).toContain(
            'Não foi possível confirmar o envio. Confira no PC antes de tentar de novo.',
          );
          expect(alert).not.toContain('Nada foi enviado.');
          expect(draft().value).toBe(typed || 'colado\naqui');
          expect(store.writeClipboard).toHaveBeenCalledOnce();
        });
      }
    }

    it('says nothing about a send dropped by an account or PC change', async () => {
      store.writeClipboard.mockResolvedValueOnce(CANCELLED);
      render({ readText });
      type('ras\ncunho');
      await paste();
      expect(root.querySelector('[role="alert"]')).toBeNull();
      expect(draft().value).toBe('ras\ncunho');
    });

    it('cannot paste while the PC is not connected', () => {
      render({ readText });
      store.phase.set('offline');
      fixture.detectChanges();
      expect(button('paste').disabled).toBe(true);
    });
  });
});
