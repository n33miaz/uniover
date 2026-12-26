import { TestBed } from '@angular/core/testing';
import { PcArmed } from '../data/pc-armed';
import { PcStore } from '../data/pc-store';
import { FAILURE, FakePcStore, createFakePcStore } from '../pc-test-kit';
import { PcShortcutSheet } from './shortcut-sheet';

describe('PcShortcutSheet', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<PcShortcutSheet>>;
  let root: HTMLElement;

  const flush = async () => {
    for (let round = 0; round < 8; round++) await Promise.resolve();
  };
  const openGroup = (group: string) => {
    root.querySelector<HTMLButtonElement>(`[data-group="${group}"] h3 button`)!.click();
    fixture.detectChanges();
  };
  const button = (label: string) =>
    root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

  beforeEach(async () => {
    localStorage.clear();
    store = createFakePcStore();
    TestBed.configureTestingModule({ providers: [{ provide: PcStore, useValue: store }] });
    fixture = TestBed.createComponent(PcShortcutSheet);
    fixture.detectChanges();
    await fixture.whenStable();
    root = fixture.nativeElement;
  });

  afterEach(() => {
    fixture.destroy();
    localStorage.clear();
  });

  it('opens as a modal named Shortcuts', () => {
    const dialog = root.querySelector('dialog')!;
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(root.querySelector('h2')?.textContent?.trim()).toBe('Atalhos');
    expect(dialog.getAttribute('aria-labelledby')).toBe('pc-shortcuts-title');
  });

  it('has the grabber of the other sheets', () => {
    expect(root.querySelector('dialog > .grabber')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('plays its way out before it tells the page it closed', async () => {
    const dialog = root.querySelector('dialog')!;
    let end!: () => void;
    const finished = new Promise<void>((resolve) => (end = resolve));
    Object.defineProperty(dialog, 'getAnimations', { value: () => [{ finished }] });
    let closed = false;
    fixture.componentInstance.closed.subscribe(() => (closed = true));
    button('Fechar').click();
    expect(dialog.classList).toContain('closing');
    expect(closed).toBe(false);
    end();
    await vi.waitFor(() => expect(closed).toBe(true));
    expect(dialog.open).toBe(false);
  });

  it('starts with the focus on the title, so no button looks switched on', () => {
    expect(document.activeElement).toBe(root.querySelector('h2'));
  });

  it('shows the armed keys in the sheet header, and a tap on one lets it go', () => {
    const armed = TestBed.inject(PcArmed);
    expect(root.querySelector('app-pc-armed-pills .pill')).toBeNull();
    armed.toggle('WIN');
    fixture.detectChanges();
    const pill = root.querySelector<HTMLButtonElement>('app-pc-armed-pills .pill')!;
    expect(pill.textContent?.trim()).toBe('Win');
    expect(pill.getAttribute('aria-label')).toBe('Soltar Win');
    pill.click();
    fixture.detectChanges();
    TestBed.tick();
    expect(armed.has('WIN')).toBe(false);
    // O foco não se perde: com a última pílula fora, vai para o título da folha.
    expect(document.activeElement).toBe(root.querySelector('h2'));
    expect(root.querySelector('app-pc-armed-pills .pill')).toBeNull();
  });

  it('the armed key goes with the shortcut that is tapped, and the pill goes away', async () => {
    TestBed.inject(PcArmed).toggle('WIN');
    fixture.detectChanges();
    openGroup('edit');
    root.querySelector<HTMLButtonElement>('[data-shortcut="find"]')!.click();
    await flush();
    expect(store.sendKey).toHaveBeenCalledExactlyOnceWith('F', ['CTRL', 'WIN']);
    fixture.detectChanges();
    expect(root.querySelector('app-pc-armed-pills .pill')).toBeNull();
  });

  it('stays open after a tap, so the next tap chains', async () => {
    let closed = 0;
    fixture.componentInstance.closed.subscribe(() => closed++);
    openGroup('window');
    root.querySelector<HTMLButtonElement>('[data-shortcut="switch-window"]')!.click();
    await flush();
    root.querySelector<HTMLButtonElement>('[data-shortcut="switch-window"]')!.click();
    await flush();
    expect(store.sendKey.mock.calls).toEqual([
      ['TAB', ['ALT']],
      ['TAB', ['ALT']],
    ]);
    expect(closed).toBe(0);
    expect(root.querySelector('dialog')?.hasAttribute('open')).toBe(true);
  });

  it('closes when "Trocar Janela" holds the Alt, so the switcher bar is in view', async () => {
    store.capabilities.set(['pc.key.v2']);
    let closed = 0;
    fixture.componentInstance.closed.subscribe(() => closed++);
    openGroup('window');
    root.querySelector<HTMLButtonElement>('[data-shortcut="switch-window"]')!.click();
    await flush();
    expect(closed).toBe(1);
  });

  it('the row of Media closes it and then asks for Media', () => {
    const told: string[] = [];
    fixture.componentInstance.closed.subscribe(() => told.push('closed'));
    fixture.componentInstance.media.subscribe(() => told.push('media'));
    root.querySelector<HTMLButtonElement>('.media')!.click();
    expect(told).toEqual(['closed', 'media']);
    expect(root.querySelector('dialog')!.open).toBe(false);
  });

  it('the X closes it', () => {
    let closed = 0;
    fixture.componentInstance.closed.subscribe(() => closed++);
    button('Fechar').click();
    expect(closed).toBe(1);
  });

  it('the pencil turns editing on and off, and while on a tap pins instead of sending', async () => {
    expect(button('Editar fixados').getAttribute('aria-pressed')).toBe('false');
    button('Editar fixados').click();
    fixture.detectChanges();
    expect(button('Editar fixados').getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('h2')?.textContent?.trim()).toBe('Toque para fixar');
    openGroup('edit');
    root.querySelector<HTMLButtonElement>('[data-shortcut="save"]')!.click();
    await flush();
    expect(store.sendKey).not.toHaveBeenCalled();
    button('Editar fixados').click();
    fixture.detectChanges();
    expect(button('Editar fixados').getAttribute('aria-pressed')).toBe('false');
  });

  it('tells the failure of a shortcut inside the sheet, which covers the notice of the page', () => {
    expect(root.querySelector('[role="alert"]')).toBeNull();
    store.notice.set(FAILURE);
    fixture.detectChanges();
    expect(root.querySelector('dialog [role="alert"]')?.textContent).toBe(
      'O PC está desconectado.',
    );
  });
});
