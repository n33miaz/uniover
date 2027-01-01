import { afterEach, beforeEach, vi } from 'vitest';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ClimateAvailability } from '../../core/modules/climate-availability';
import { ModulePrefs, modulePrefsStorageKey } from '../../core/modules/module-prefs';
import { ModuleRegistry } from '../../core/modules/module-registry';
import { PcAvailability, PcStatus } from '../../core/modules/pc-availability';
import { SessionState } from '../../core/session/session-state';
import { HomeStatus, HomeStatusPort } from '../../core/status/home-status.port';
import { ClockService } from '../../core/time/clock.service';
import { HomePage } from './home-page';

/** Shared setup of the home page specs: call it inside `describe`, it registers the hooks. */
export function setupHomePage() {
  const status = signal<HomeStatus>({
    userName: null,
    agent: 'unknown',
    watcher: 'unknown',
    serviceDown: false,
    agentLinked: null,
  });
  const loading = signal(false);
  /**
   * O estado do PC é o da API: aqui um dublê, para o cartão do Controle do PC ser provado em todos os estados. `null` é "a API
   * ainda não respondeu".
   */
  const pcStatus = signal<PcStatus | null>(null);
  const setPc = (available: boolean | null) =>
    pcStatus.set(
      available === null
        ? null
        : { available, online: available, apps: [], capabilities: [], volume: null },
    );
  const pcRefresh = vi.fn(() => Promise.resolve(true));
  const release = vi.fn();
  /** The air conditioners: off, as in a house whose API answers 404. */
  const climate = { available: signal(false), ask: vi.fn(() => Promise.resolve()) };
  const watch = vi.fn(() => release);
  /** A escolha da Início é guardada por conta: a do dono que usa a tela nestes testes. */
  const ACCOUNT = 'conta-dono';
  const KEY = modulePrefsStorageKey(ACCOUNT);

  afterEach(() => {
    // A conta identificada deixa dicas no armazenamento, que os outros arquivos de teste dividem.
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
    // Por padrão a casa já respondeu que não tem computador com o controle ligado.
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
  const titles = (el: HTMLElement) =>
    Array.from(el.querySelectorAll('article h3')).map((h) => h.textContent?.trim());
  const PLANNED = [
    'Saúde e Eventos',
    'Monitor dos Serviços',
    'Rede da Casa',
    'Backup de Fotos',
    'Avisos',
    'PC',
  ];
  const WORKING = ['TV', 'Treino', 'Compras', 'Vídeos'];
  /** O administrador libera estes "em breve" para a Início (por padrão nenhum aparece). */
  const showSoon = (
    ids: readonly string[] = ['health', 'monitor', 'network', 'backup', 'notifications', 'pc'],
  ) => TestBed.inject(ModulePrefs).soonVisible.set(ids);
  /** Preferência guardada com todos os módulos do catálogo, ligados ou desligados, na ordem do catálogo. */
  const storeAll = (enabled: (id: string) => boolean) =>
    localStorage.setItem(
      KEY,
      JSON.stringify(
        TestBed.inject(ModuleRegistry).modules.map((m) => ({
          id: m.id,
          size: m.defaultSize,
          enabled: enabled(m.id),
        })),
      ),
    );

  return {
    status,
    loading,
    pcStatus,
    setPc,
    pcRefresh,
    release,
    climate,
    watch,
    ACCOUNT,
    KEY,
    render,
    titles,
    PLANNED,
    WORKING,
    showSoon,
    storeAll,
  };
}
