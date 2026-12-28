import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { TvAddApi } from './data/tv-add-api';
import { TvPrefs, tvPrefsStorageKey } from './data/tv-prefs';
import { TvStore } from './data/tv-store';
import { TvPage } from './tv-page';
import { createFakeTvStore } from './tv-test-kit';

describe('TvPage for a guest', () => {
  let root: HTMLElement;
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;

  const open = async () => {
    const store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvStore, useValue: store },
        { provide: TvAddApi, useValue: { pcs: vi.fn().mockResolvedValue([]) } },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: 'a@b.c',
      displayName: 'Alice',
      role: 'guest',
    });
    fixture = TestBed.createComponent(TvPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    root = fixture.nativeElement as HTMLElement;
  };

  beforeEach(() => localStorage.clear());
  afterEach(() => {
    TestBed.inject(TvPrefs).reset();
    localStorage.clear();
  });

  it('gives the guest the same way back to Início, while keeping name, state, menu and power', async () => {
    await open();
    expect(root.querySelector('a.back')?.getAttribute('href')).toBe('/');
    expect(root.querySelector('a.back')?.getAttribute('aria-label')).toBe('Voltar ao Início');
    expect(root.querySelector('h1')?.textContent?.trim()).toBe('TV');
    expect(root.querySelector('button[aria-label="Desligar a TV"]')).not.toBeNull();
    expect(root.querySelector('.head button[aria-label="Mais opções"]')).not.toBeNull();
    expect(root.querySelector('app-tv-control')).not.toBeNull();
  });

  it('puts the state dot and power on the right, back and the menu on the left, for the guest too', async () => {
    await open();
    expect(
      [...root.querySelectorAll('.head .lead > *')].map((el) => el.getAttribute('aria-label')),
    ).toEqual(['Voltar ao Início', 'Mais opções']);
    expect(
      [...root.querySelectorAll('.head .actions > *')].map(
        (el) => el.getAttribute('aria-label') ?? el.tagName.toLowerCase(),
      ),
    ).toEqual(['app-status-indicator', 'Desligar a TV']);
  });

  it('shows the guest the menu without the one thing that changes the TV for everybody', async () => {
    await open();
    root.querySelector<HTMLButtonElement>('.head button[aria-label="Mais opções"]')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(
      [...root.querySelectorAll('app-tv-menu .ui-row-title, app-tv-menu .tile span')].map((el) =>
        el.textContent?.trim(),
      ),
    ).toEqual(['Apps da TV', 'Mais botões', 'Personalizar', 'Limpar', 'Conectar nova TV', 'Ajuda']);
    expect(root.querySelector('app-tv-menu a[href="/ajustes/sistema"]')).toBeNull();
    expect(root.querySelector('app-tv-menu .ui-chip')).toBeNull();
    expect(root.querySelector('app-tv-menu #tv-menu-for-all')).toBeNull();
  });

  it('never draws the settings button, not even for the guest: the header is back, the name and the right group', async () => {
    await open();
    const head = root.querySelector('.head')!;
    expect(head.children).toHaveLength(3);
    expect(head.children[0].classList.contains('lead')).toBe(true);
    expect(head.children[0].children).toHaveLength(2);
    expect(head.children[0].children[0].getAttribute('href')).toBe('/');
    expect(head.children[1].classList.contains('name')).toBe(true);
    expect(head.children[2].classList.contains('actions')).toBe(true);
    expect(head.querySelector('a[href="/ajustes"], a.settings')).toBeNull();
  });

  it('can name the TV for itself: the nickname is kept on this device, with no server involved', async () => {
    await open();
    TestBed.inject(TvPrefs).set({ name: 'Quarto da Alice' });
    fixture.detectChanges();
    expect(root.querySelector('h1')?.textContent?.trim()).toBe('Quarto da Alice');
    expect(JSON.parse(localStorage.getItem(tvPrefsStorageKey('1')) ?? 'null').name).toBe(
      'Quarto da Alice',
    );
  });
});
