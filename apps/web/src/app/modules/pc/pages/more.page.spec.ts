import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { PcSharing } from '../data/pc-sharing';
import { PcStore } from '../data/pc-store';
import { FakePcStore, createFakePcStore } from '../pc-test-kit';
import { PC_ROUTES } from '../pc.routes';
import { MorePage } from './more.page';

describe('MorePage', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<MorePage>>;
  let root: HTMLElement;

  beforeEach(() => {
    store = createFakePcStore();
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: PcStore, useValue: store }],
    });
    fixture = TestBed.createComponent(MorePage);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });

  afterEach(() => fixture.destroy());

  it('has one wide row per subject, with no explanatory text', () => {
    const rows = [...root.querySelectorAll('.ui-row')].map((row) => row.textContent?.trim());
    expect(rows).toEqual(['Controles de Apps', 'Energia', 'Ajustes']);
    expect(root.querySelectorAll('p')).toHaveLength(0);
  });

  const row = (name: string) =>
    [...root.querySelectorAll<HTMLElement>('.ui-row')].find((r) => r.textContent?.trim() === name)!;

  it('Controls is a link to its own screen', () => {
    expect([...root.querySelectorAll('a.ui-row')].map((a) => a.getAttribute('href'))).toEqual([
      '/pc/controles',
    ]);
  });

  it('Power opens the power window over the page, and closing it stays here', async () => {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl');
    expect(root.querySelector('app-power-window')).toBeNull();
    row('Energia').click();
    await fixture.whenStable();
    fixture.detectChanges();
    const dialog = root.querySelector('app-power-window dialog')!;
    expect(dialog.getAttribute('aria-label')).toBe('Energia do PC');
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    fixture.detectChanges();
    expect(root.querySelector('app-power-window')).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('the old address of the power page opens the window at once, and closing it leaves the address', async () => {
    fixture.destroy();
    const { data } = PC_ROUTES[0].children!.find((route) => route.path === 'energia')!;
    TestBed.inject(ActivatedRoute).snapshot.data = data!;
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    fixture = TestBed.createComponent(MorePage);
    root = fixture.nativeElement;
    fixture.detectChanges();
    await fixture.whenStable();
    const dialog = root.querySelector('app-power-window dialog')!;
    expect(dialog.hasAttribute('open')).toBe(true);
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    fixture.detectChanges();
    expect(root.querySelector('app-power-window')).toBeNull();
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/pc/mais', { replaceUrl: true });
  });

  it('has neither the row nor the window of a shared PC without the power', () => {
    fixture.destroy();
    vi.spyOn(TestBed.inject(PcSharing), 'can').mockImplementation((scope) => scope !== 'power');
    const { data } = PC_ROUTES[0].children!.find((route) => route.path === 'energia')!;
    TestBed.inject(ActivatedRoute).snapshot.data = data!;
    fixture = TestBed.createComponent(MorePage);
    root = fixture.nativeElement;
    fixture.detectChanges();
    expect(row('Energia')).toBeUndefined();
    expect(root.querySelector('app-power-window')).toBeNull();
  });

  it('shows the clipboard row only for a PC that declared it', () => {
    store.capabilities.set(['pc.clipboard.v1']);
    fixture.detectChanges();
    expect([...root.querySelectorAll('.ui-row')].map((row) => row.textContent?.trim())).toEqual([
      'Controles de Apps',
      'Energia',
      'Área de Transferência',
      'Ajustes',
    ]);
    expect(root.querySelector('a[href="/pc/area-de-transferencia"]')).not.toBeNull();
  });

  it('Settings opens the settings sheet', async () => {
    expect(root.querySelector('dialog')).toBeNull();
    row('Ajustes').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('dialog')?.hasAttribute('open')).toBe(true);
  });
});
