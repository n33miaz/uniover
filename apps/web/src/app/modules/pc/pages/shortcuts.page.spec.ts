import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { PcArmed } from '../data/pc-armed';
import { PcStore } from '../data/pc-store';
import { FakePcStore, createFakePcStore } from '../pc-test-kit';
import { ShortcutsPage } from './shortcuts.page';

describe('ShortcutsPage', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<ShortcutsPage>>;
  let root: HTMLElement;
  const media = () => root.querySelector<HTMLAnchorElement>('.media')!;

  const flush = async () => {
    for (let round = 0; round < 8; round++) await Promise.resolve();
  };

  const newTab = () => {
    root.querySelector<HTMLButtonElement>('[data-group="browser"] h3 button')!.click();
    fixture.detectChanges();
    return root.querySelector<HTMLButtonElement>('[data-shortcut="new-tab"]')!;
  };

  beforeEach(() => {
    localStorage.clear();
    store = createFakePcStore();
    TestBed.configureTestingModule({
      providers: [{ provide: PcStore, useValue: store }],
    });
    fixture = TestBed.createComponent(ShortcutsPage);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });

  afterEach(() => {
    fixture.destroy();
    localStorage.clear();
  });

  it('shows the whole catalog in the tab itself, with no explanatory text', () => {
    expect(root.querySelectorAll('.cells.pinned .cell').length).toBe(4);
    expect(root.querySelectorAll('app-pc-fold').length).toBe(4);
    expect(root.querySelectorAll('p').length).toBe(0);
  });

  it('shows the armed keys on the tab, so Win+Ctrl+F cannot fire unseen', () => {
    expect(root.querySelector('app-pc-armed-pills .pills')).toBeNull();
    TestBed.inject(PcArmed).toggle('WIN');
    TestBed.inject(PcArmed).toggle('CTRL');
    fixture.detectChanges();
    const pills = [...root.querySelectorAll('app-pc-armed-pills .pill')].map((item) =>
      item.textContent?.trim(),
    );
    expect(pills).toEqual(['Ctrl', 'Win']);
  });

  it('has no X, and one row that leads to the Media page', () => {
    expect(root.querySelector('button[aria-label="Fechar"]')).toBeNull();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    expect(media().textContent?.trim()).toBe('Vídeo e slides ficam em Mídia');
    media().click();
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/pc/midia');
  });

  it('a tap sends the shortcut', async () => {
    newTab().click();
    await flush();
    expect(store.sendKey).toHaveBeenCalledExactlyOnceWith('T', ['CTRL']);
  });

  it('the pencil switches to editing, where a tap pins', async () => {
    const pencil = root.querySelector<HTMLButtonElement>('button[aria-label="Editar fixados"]')!;
    pencil.click();
    fixture.detectChanges();
    expect(pencil.getAttribute('aria-pressed')).toBe('true');
    newTab().click();
    await flush();
    expect(store.sendKey).not.toHaveBeenCalled();
  });
});
