import { TestBed } from '@angular/core/testing';
import { PcArmed } from '../data/pc-armed';
import { PcPinned } from '../data/pc-pinned';
import { PcSharing } from '../data/pc-sharing';
import { PcStore } from '../data/pc-store';
import { MAX_PINNED, SHORTCUTS } from '../data/pc-shortcuts';
import { FakePcStore, createFakePcStore } from '../pc-test-kit';
import { PcShortcutGrid } from './shortcut-grid';
import { shortcutIcon } from './shortcut-icons';

describe('PcShortcutGrid', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<PcShortcutGrid>>;
  let root: HTMLElement;

  const flush = async () => {
    for (let round = 0; round < 8; round++) await Promise.resolve();
  };
  const cell = (id: string) => root.querySelector<HTMLButtonElement>(`[data-shortcut="${id}"]`)!;
  /** O primeiro botão do atalho: o dos fixados vem antes dos grupos. */
  const titles = () => [...root.querySelectorAll('.title')].map((item) => item.textContent?.trim());

  beforeEach(() => {
    localStorage.clear();
    store = createFakePcStore();
    TestBed.configureTestingModule({ providers: [{ provide: PcStore, useValue: store }] });
    TestBed.inject(PcStore);
    fixture = TestBed.createComponent(PcShortcutGrid);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });

  afterEach(() => {
    fixture.destroy();
    localStorage.clear();
  });

  it('shows Pinned first and then every group, with what each shortcut does and its keys small', () => {
    expect(titles()).toEqual([
      'Fixados',
      'Edição',
      'Janela',
      'Sistema',
      'Navegador',
      'Vídeo',
      'Apresentação',
    ]);
    const copy = cell('copy');
    expect(copy.querySelector('.name')?.textContent?.trim()).toBe('Copiar');
    expect(copy.querySelector('.keys')?.textContent?.trim()).toBe('Ctrl+C');
  });

  it('does not offer to lock a shared PC without the power, pinned or not', () => {
    expect(cell('lock')).not.toBeNull();
    fixture.destroy();
    vi.spyOn(TestBed.inject(PcSharing), 'can').mockImplementation((scope) => scope !== 'power');
    fixture = TestBed.createComponent(PcShortcutGrid);
    fixture.detectChanges();
    root = fixture.nativeElement;
    expect(cell('lock')).toBeNull();
    expect(cell('copy')).not.toBeNull();
  });

  it('tapping sends the shortcut as keys and modifiers, and the grid stays as it is', async () => {
    cell('copy').click();
    await flush();
    cell('switch-window').click();
    await flush();
    expect(store.sendKey.mock.calls).toEqual([
      ['C', ['CTRL']],
      ['TAB', ['ALT']],
    ]);
    expect(root.querySelectorAll('.cell').length).toBeGreaterThan(40);
  });

  describe('what needs pc.key.v2', () => {
    const NEWER = [
      'print-screen',
      'context-menu',
      'zoom-in',
      'zoom-out',
      'zoom-reset',
      'slides-goto',
    ];

    it('is not shown on a PC that did not declare the capability (an old agent never gets a dead button)', () => {
      for (const id of NEWER) expect(cell(id), id).toBeNull();
      expect(cell('screenshot')).not.toBeNull();
    });

    it('appears when the PC declares it, in its own group', () => {
      store.capabilities.set(['pc.key.v2']);
      fixture.detectChanges();
      for (const id of NEWER) expect(cell(id), id).not.toBeNull();
      expect(cell('zoom-in').querySelector('.keys')?.textContent?.trim()).toBe('Ctrl+=');
      expect(cell('zoom-out').querySelector('.keys')?.textContent?.trim()).toBe('Ctrl+-');
      expect(cell('zoom-reset').querySelector('.keys')?.textContent?.trim()).toBe('Ctrl+0');
      expect(cell('print-screen').querySelector('.name')?.textContent?.trim()).toBe('Print Screen');
    });

    it('a pinned one is hidden too on a PC without it, and comes back with it', () => {
      TestBed.inject(PcPinned).toggle('zoom-in');
      fixture.detectChanges();
      expect(root.querySelectorAll('[data-shortcut="zoom-in"]')).toHaveLength(0);
      store.capabilities.set(['pc.key.v2']);
      fixture.detectChanges();
      expect(root.querySelectorAll('[data-shortcut="zoom-in"]')).toHaveLength(1);
      expect(root.querySelector('.cells.pinned [data-shortcut="zoom-in"]')).not.toBeNull();
    });

    it('tapping sends the new keys with their modifiers', async () => {
      store.capabilities.set(['pc.key.v2']);
      fixture.detectChanges();
      for (const id of ['zoom-in', 'zoom-out', 'zoom-reset', 'print-screen', 'context-menu']) {
        cell(id).click();
        await flush();
      }
      expect(store.sendKey.mock.calls).toEqual([
        ['EQUALS', ['CTRL']],
        ['MINUS', ['CTRL']],
        ['D0', ['CTRL']],
        ['PRINT_SCREEN', []],
        ['APPS', []],
      ]);
    });

    /** Digita no campo como a pessoa (o valor e o evento de entrada) e toca no botão "Ir". */
    const typeSlide = async (value: string) => {
      const field = root.querySelector<HTMLInputElement>('.goto-input')!;
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      root.querySelector<HTMLButtonElement>('.goto-go')!.click();
      await flush();
      fixture.detectChanges();
      return field;
    };

    const openGoto = () => {
      store.capabilities.set(['pc.key.v2']);
      fixture.detectChanges();
      cell('slides-goto').click();
      fixture.detectChanges();
    };

    it('go to slide N opens a number field, with focus, and sends the digits and Enter', async () => {
      store.capabilities.set(['pc.key.v2']);
      fixture.detectChanges();
      document.body.append(root);
      expect(root.querySelector('.goto')).toBeNull();
      expect(cell('slides-goto').getAttribute('aria-expanded')).toBe('false');
      cell('slides-goto').click();
      fixture.detectChanges();
      expect(cell('slides-goto').getAttribute('aria-expanded')).toBe('true');
      const field = root.querySelector<HTMLInputElement>('.goto-input')!;
      expect(document.activeElement).toBe(field);
      await typeSlide('12');
      expect(store.sendKey.mock.calls).toEqual([
        ['D1', []],
        ['D2', []],
        ['ENTER', []],
      ]);
      expect(field.value).toBe('');
      root.remove();
    });

    it('the form turns the browser validation off, so every invalid value gets our own message', () => {
      openGoto();
      expect(root.querySelector('.goto')!.hasAttribute('novalidate')).toBe(true);
    });

    it.each(['', '   ', '0', '00', 'abc', '1a', '1234', '-3', '1.5'])(
      'go to slide refuses %j with our own message and sends nothing',
      async (bad) => {
        openGoto();
        await typeSlide(bad);
        expect(store.sendKey).not.toHaveBeenCalled();
        expect(root.querySelector('.note')?.textContent).toContain('de 1 a 999');
      },
    );

    it('a refusal is cleared by the next good number', async () => {
      openGoto();
      await typeSlide('x');
      expect(root.querySelector('.note')).not.toBeNull();
      await typeSlide('7');
      expect(root.querySelector('.note')).toBeNull();
      expect(store.sendKey.mock.calls).toEqual([
        ['D7', []],
        ['ENTER', []],
      ]);
    });

    it('tapping the cell again closes the field', () => {
      openGoto();
      cell('slides-goto').click();
      fixture.detectChanges();
      expect(root.querySelector('.goto')).toBeNull();
      expect(cell('slides-goto').getAttribute('aria-expanded')).toBe('false');
    });
  });

  describe('"Trocar janela"', () => {
    it('on a PC without pc.key.v2 it stays a one-tap Alt+Tab', async () => {
      cell('switch-window').click();
      await flush();
      expect(store.sendKey.mock.calls).toEqual([['TAB', ['ALT']]]);
    });

    it('on a PC with it, it holds the Alt, gives the first Tab and asks the sheet to close', async () => {
      store.capabilities.set(['pc.key.v2']);
      fixture.detectChanges();
      let began = 0;
      fixture.componentInstance.began.subscribe(() => began++);
      cell('switch-window').click();
      await flush();
      expect(store.sendKey.mock.calls).toEqual([
        ['ALT', [], { action: 'DOWN' }],
        ['TAB', []],
      ]);
      expect(began).toBe(1);
    });

    it('with the PC away it does nothing', async () => {
      store.capabilities.set(['pc.key.v2']);
      store.phase.set('offline');
      fixture.detectChanges();
      cell('switch-window').click();
      await flush();
      expect(store.sendKey).not.toHaveBeenCalled();
    });
  });

  it('the armed keys add to the shortcut and let go', async () => {
    TestBed.inject(PcArmed).toggle('SHIFT');
    cell('reload').click();
    await flush();
    expect(store.sendKey).toHaveBeenCalledExactlyOnceWith('F5', ['SHIFT']);
    expect(TestBed.inject(PcArmed).armed().size).toBe(0);
  });

  it('Lock is the power action, not a key', async () => {
    cell('lock').click();
    await flush();
    expect(store.power).toHaveBeenCalledExactlyOnceWith('LOCK');
    expect(store.sendKey).not.toHaveBeenCalled();
  });

  it('a failure to lock is shown in the grid', async () => {
    store.power.mockResolvedValueOnce({ kind: 'offline', message: 'O PC está desconectado.' });
    cell('lock').click();
    await flush();
    fixture.detectChanges();
    expect(root.querySelector('.note')?.textContent).toContain('O PC está desconectado.');
  });

  it('every cell is off, and sends nothing, with the PC away', () => {
    store.phase.set('offline');
    fixture.detectChanges();
    const cells = [...root.querySelectorAll<HTMLButtonElement>('.cell')];
    expect(cells.every((item) => item.disabled)).toBe(true);
    cells[0].click();
    expect(store.sendKey).not.toHaveBeenCalled();
  });

  describe('the pinned ones', () => {
    const large = () => [...root.querySelectorAll<HTMLElement>('.cells.pinned .cell')];

    it('come first as large tiles, each with a drawing, what it does and its keys', () => {
      expect(large().map((item) => item.dataset['shortcut'])).toEqual([
        'copy',
        'paste',
        'screenshot',
        'lock',
      ]);
      for (const item of large()) {
        const drawing = item.querySelector('svg.icon')!;
        expect(drawing.getAttribute('aria-hidden')).toBe('true');
        expect(drawing.querySelector('path')?.getAttribute('d')).toBeTruthy();
      }
      expect(root.querySelectorAll('.cells:not(.pinned) svg')).toHaveLength(0);
    });

    it('leave their group, so each shortcut shows once', () => {
      const ids = [...root.querySelectorAll<HTMLElement>('.cell')].map(
        (item) => item.dataset['shortcut'],
      );
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toHaveLength(SHORTCUTS.filter((shortcut) => !shortcut.needs).length);
    });

    it('stay in their group too while editing, so nothing moves under the finger', () => {
      fixture.componentRef.setInput('editing', true);
      fixture.detectChanges();
      expect(root.querySelectorAll('[data-shortcut="copy"]')).toHaveLength(2);
    });

    it('a group with everything pinned is not shown empty', () => {
      const pinned = TestBed.inject(PcPinned);
      for (const id of [...pinned.ids()]) pinned.toggle(id);
      for (const shortcut of SHORTCUTS) {
        if (shortcut.group === 'edit') pinned.toggle(shortcut.id);
      }
      fixture.detectChanges();
      expect(titles().slice(0, 2)).toEqual(['Fixados', 'Janela']);
    });

    it('every shortcut of the catalog has a drawing to be pinned with', () => {
      for (const shortcut of SHORTCUTS) expect(shortcutIcon(shortcut), shortcut.id).toMatch(/^M/);
    });
  });

  describe('editing', () => {
    beforeEach(() => {
      fixture.componentRef.setInput('editing', true);
      fixture.detectChanges();
    });

    it('tapping pins and unpins instead of sending', async () => {
      const pinned = TestBed.inject(PcPinned);
      cell('save').click();
      await flush();
      expect(pinned.isPinned('save')).toBe(true);
      expect(store.sendKey).not.toHaveBeenCalled();
      fixture.detectChanges();
      expect(
        [...root.querySelectorAll('[data-shortcut="save"]')].every(
          (item) => item.getAttribute('aria-pressed') === 'true',
        ),
      ).toBe(true);
      cell('save').click();
      expect(pinned.isPinned('save')).toBe(false);
    });

    it('marks what is pinned with a pressed state, and everything else as not pressed', () => {
      const copies = [...root.querySelectorAll('[data-shortcut="copy"]')];
      expect(copies.every((item) => item.getAttribute('aria-pressed') === 'true')).toBe(true);
      expect(cell('save').getAttribute('aria-pressed')).toBe('false');
    });

    it('works with the PC away (it is only choosing)', () => {
      store.phase.set('offline');
      fixture.detectChanges();
      expect(cell('save').disabled).toBe(false);
    });

    it('says so when the pinned list is full', () => {
      const pinned = TestBed.inject(PcPinned);
      for (const shortcut of SHORTCUTS) {
        if (pinned.ids().length >= MAX_PINNED) break;
        pinned.toggle(shortcut.id);
      }
      const free = SHORTCUTS.find((shortcut) => !pinned.isPinned(shortcut.id))!;
      fixture.detectChanges();
      cell(free.id).click();
      fixture.detectChanges();
      expect(root.querySelector('.note')?.textContent).toContain('Fixados cheio');
      expect(pinned.isPinned(free.id)).toBe(false);
    });

    it('shows the Pinned group even when nothing is pinned, to say where they go', () => {
      const pinned = TestBed.inject(PcPinned);
      for (const id of [...pinned.ids()]) pinned.toggle(id);
      fixture.detectChanges();
      expect(titles()[0]).toBe('Fixados');
      fixture.componentRef.setInput('editing', false);
      fixture.detectChanges();
      expect(titles()[0]).toBe('Edição');
    });
  });
});
