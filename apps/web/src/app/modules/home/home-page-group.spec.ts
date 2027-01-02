import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ClimateAvailability } from '../../core/modules/climate-availability';
import { ModuleDefinition, ModuleRegistry } from '../../core/modules/module-registry';
import { PcAvailability, PcStatus } from '../../core/modules/pc-availability';
import { SessionState } from '../../core/session/session-state';
import { HomeStatus, HomeStatusPort } from '../../core/status/home-status.port';
import { ClockService } from '../../core/time/clock.service';
import { HomePage } from './home-page';

describe('HomePage', () => {
  const status = signal<HomeStatus>({
    userName: null,
    agent: 'unknown',
    watcher: 'unknown',
    serviceDown: false,
    agentLinked: null,
  });
  const loading = signal(false);
  const pcStatus = signal<PcStatus | null>(null);
  const setPc = (available: boolean | null) =>
    pcStatus.set(
      available === null
        ? null
        : { available, online: available, apps: [], capabilities: [], volume: null },
    );
  const pcRefresh = vi.fn(() => Promise.resolve(true));
  const release = vi.fn();
  const climate = { available: signal(false), ask: vi.fn(() => Promise.resolve()) };
  const watch = vi.fn(() => release);
  const ACCOUNT = 'conta-dono';

  afterEach(() => {
    localStorage.clear();
  });

  beforeEach(() => {
    localStorage.clear();
    status.set({
      userName: null,
      agent: 'unknown',
      watcher: 'unknown',
      serviceDown: false,
      agentLinked: null,
    });
    loading.set(false);
    setPc(false);
    pcRefresh.mockClear();
    climate.available.set(false);
    climate.ask.mockClear();
    release.mockClear();
    watch.mockClear();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: HomeStatusPort, useValue: { status, loading, watch } },
        { provide: PcAvailability, useValue: { status: pcStatus, refresh: pcRefresh } },
        { provide: ClimateAvailability, useValue: climate },
      ],
    });
    TestBed.inject(ClockService).now.set(new Date('2026-10-18T09:30:00'));
    TestBed.inject(SessionState).setUser({
      id: ACCOUNT,
      email: 'dono@exemplo.com',
      displayName: 'Dono',
      role: 'owner',
    });
  });

  async function render() {
    const fixture = TestBed.createComponent(HomePage);
    await fixture.whenStable();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  describe('a catalog with incomplete modules', () => {
    const module = (id: string, extra: Partial<ModuleDefinition> = {}): ModuleDefinition => ({
      id,
      title: `Module ${id}`,
      description: '',
      icon: 'bag',
      status: 'available',
      defaultSize: 'small',
      ...extra,
    });

    async function renderCatalog(...modules: ModuleDefinition[]) {
      setPc(true);
      Object.assign(TestBed.inject(ModuleRegistry), { modules });
      return (await render()).el;
    }

    it('names the button after the module when it has no action of its own', async () => {
      const el = await renderCatalog(module('plain', { route: '/plain' }));
      const link = el.querySelector('article[data-module="plain"] a.card-link')!;
      expect(link.getAttribute('href')).toBe('/plain');
      expect(link.textContent?.trim()).toBe('Abrir Module plain');
    });

    it('draws a working module without a path as a card that opens nothing, and not as "Em Breve"', async () => {
      const el = await renderCatalog(module('screenless', { actionLabel: 'Open' }));
      const card = el.querySelector('article[data-module="screenless"]')!;
      expect(card.querySelector('h3')?.textContent?.trim()).toBe('Module screenless');
      expect(card.querySelector('a, button')).toBeNull();
      expect(card.classList.contains('ui-press')).toBe(false);
      expect(card.querySelector('app-home-soon-badge')).toBeNull();
    });

    it('hides the agent mark when the catalog has no TV', async () => {
      status.set({ ...status(), agent: 'online', agentLinked: true });
      const el = await renderCatalog(module('plain', { route: '/plain' }));
      expect(el.querySelector('.agent-status')).toBeNull();
    });
  });
});
