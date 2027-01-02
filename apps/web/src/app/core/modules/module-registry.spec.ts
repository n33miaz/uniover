import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { ModuleRegistry } from './module-registry';
import { ClimateAvailability } from './climate-availability';
import { VacuumAvailability } from './vacuum-availability';
import { PcAvailability } from './pc-availability';
import { SCOPED_MODULE_SLUGS } from './module-slugs';

describe('ModuleRegistry', () => {
  const registry = () => TestBed.inject(ModuleRegistry);

  it('lists TV, Treino, Compras and Vídeos first, Ar by what the API says, Aspirador by the app, then the planned modules in order', () => {
    expect(registry().modules.map((m) => [m.id, m.status])).toEqual([
      ['tv', 'available'],
      ['training', 'available'],
      ['shopping', 'available'],
      ['videos', 'available'],
      ['climate', 'off'],
      ['vacuum', 'off'],
      ['health', 'soon'],
      ['monitor', 'soon'],
      ['network', 'soon'],
      ['backup', 'soon'],
      ['notifications', 'soon'],
      ['pc', 'soon'],
    ]);
  });

  it('titles the planned modules in pt-BR', () => {
    expect(
      registry()
        .modules.slice(6)
        .map((m) => m.title),
    ).toEqual([
      'Saúde e Eventos',
      'Monitor dos Serviços',
      'Rede da Casa',
      'Backup de Fotos',
      'Avisos',
      'PC',
    ]);
  });

  it('only modules with a screen have a slug, and the slugs match the service worker list', () => {
    const withSlug = registry().modules.flatMap((m) => (m.slug ? [m.slug] : []));
    expect(withSlug).toEqual([...SCOPED_MODULE_SLUGS]);
    // TV, Treino, Compras, Vídeos têm tela; Compras e Controle do PC têm tela no app principal; os demais planejados ainda
    // não têm caminho nem ação.
    for (const planned of registry().modules.slice(3)) {
      if (planned.id === 'videos') {
        // Vídeos tem rota no app principal (não é slug escopado).
        expect(planned.route).toBe('/videos');
        expect(planned.actionLabel).toBeDefined();
        continue;
      }
      if (planned.id === 'climate') {
        expect(planned.route).toBe('/ar');
        continue;
      }
      if (planned.id === 'vacuum') {
        expect(planned.route).toBe('/aspirador');
        continue;
      }
      if (planned.id === 'pc') {
        expect(planned.route, planned.id).toBeUndefined();
        continue;
      }
      expect(planned.slug, planned.id).toBeUndefined();
      if (planned.id === 'shopping') continue;
      expect(planned.route, planned.id).toBeUndefined();
      expect(planned.actionLabel, planned.id).toBeUndefined();
    }
  });

  it('keeps TV Livre out of the Início module list', () => {
    expect(registry().find('tv-livre')).toBeUndefined();
    expect(SCOPED_MODULE_SLUGS).not.toContain('tv-livre');
  });

  it('describes and draws an icon for every module, and every id is unique', () => {
    const modules = registry().modules;
    for (const module of modules) {
      expect(module.description.trim().length, module.id).toBeGreaterThan(0);
    }
    expect(new Set(modules.map((m) => m.id)).size).toBe(modules.length);
    expect(modules.find((m) => m.id === 'vacuum')!.icon).toBe('vacuum');
    expect(new Set(modules.map((m) => m.icon)).size).toBe(modules.length);
    expect(new Set(modules.map((m) => m.icon)).size).toBe(modules.length);
  });

  it('finds modules by id and builds their path (none for a planned one)', () => {
    const tv = registry().find('tv')!;
    expect(registry().path(tv)).toBe('/tv');
    expect(registry().path(registry().find('training')!)).toBe('/treino');
    expect(registry().path(registry().find('shopping')!)).toBe('/compras');
    expect(registry().path(registry().find('health')!)).toBeNull();
    expect(registry().find('nada')).toBeUndefined();
  });

  it('draws Compras as a shopping bag', () => {
    expect(registry().find('shopping')!.icon).toBe('bag');
  });

  it('opens the air conditioners only while the API has the module on', () => {
    const available = signal(false);
    TestBed.configureTestingModule({
      providers: [{ provide: ClimateAvailability, useValue: { available } }],
    });
    const climate = registry().find('climate')!;
    expect([climate.title, climate.description, climate.icon]).toEqual([
      'Ar',
      'Temperatura, modo e horário de desligar',
      'climate',
    ]);
    expect([registry().statusOf(climate), registry().path(climate)]).toEqual(['off', null]);
    available.set(true);
    expect(registry().path(climate)).toBe('/ar');
  });

  it('opens the robot vacuums in a browser once the account has one', () => {
    const available = signal(false);
    TestBed.configureTestingModule({
      providers: [{ provide: VacuumAvailability, useValue: { available } }],
    });
    const vacuum = registry().find('vacuum')!;
    expect(registry().statusOf(vacuum)).toBe('off');
    available.set(true);
    expect(registry().statusOf(vacuum)).toBe('available');
  });

  it('opens the robot vacuums only in an app that controls them', () => {
    const vacuum = registry().find('vacuum')!;
    expect([vacuum.title, registry().statusOf(vacuum), registry().path(vacuum)]).toEqual([
      'Aspirador',
      'off',
      null,
    ]);
    const app = window as { Capacitor?: unknown };
    app.Capacitor = { Plugins: { UniOverVacuum: { command: () => undefined } } };
    try {
      expect(registry().path(vacuum)).toBe('/aspirador');
    } finally {
      delete app.Capacitor;
    }
  });

  describe('the PC control card', () => {
    const available = signal(false);

    beforeEach(() => {
      available.set(false);
      TestBed.configureTestingModule({
        providers: [{ provide: PcAvailability, useValue: { available } }],
      });
    });

    it('is still "Em Breve", with no path, until the house has a PC with the control on', () => {
      const pc = registry().find('pc')!;
      expect(registry().statusOf(pc)).toBe('soon');
      expect(registry().path(pc)).toBeNull();
    });

    it('opens like a module as soon as a PC with the control is known, inside the main app', () => {
      available.set(true);
      const pc = registry().find('pc')!;
      expect(registry().statusOf(pc)).toBe('available');
      expect(registry().path(pc)).toBe('/pc');
    });

    it('never changes the other planned modules', () => {
      available.set(true);
      for (const id of ['health', 'monitor', 'network', 'backup', 'notifications']) {
        const planned = registry().find(id)!;
        expect(registry().statusOf(planned), id).toBe('soon');
        expect(registry().path(planned), id).toBeNull();
      }
    });
  });
});
