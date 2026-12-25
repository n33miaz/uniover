import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../core/session/session-state';
import { CapacityAlertDismissalError, CapacityReport, SystemApi } from './system-api';
import { SystemCapacitySection } from './system-capacity-section';

const MIB = 1024 * 1024;

function report(overrides: Partial<CapacityReport> = {}): CapacityReport {
  return {
    database: {
      bytes: 14.7 * MIB,
      limitBytes: 1024 * MIB,
      percent: 1.43,
      band: 'green',
      tables: [
        { schema: 'tv', name: 'command_audit', bytes: 2.6 * MIB },
        { schema: 'identity', name: 'login_audit', bytes: 336 * 1024 },
      ],
    },
    server: {
      workingSetBytes: 180 * MIB,
      heapBytes: 60 * MIB,
      memoryLimitBytes: 512 * MIB,
      memoryPercent: 35.2,
      memoryBand: 'green',
      startedAt: '2026-10-30T10:00:00Z',
      uptimeSeconds: 3 * 86400 + 4 * 3600,
      monthHours: 684,
      hoursLimit: 750,
      hoursPercent: 91.2,
      hoursBand: 'neutral',
      hoursProjected: 744,
      servicesInWorkspace: 1,
    },
    growth: {
      points: [
        { day: '2026-10-29', bytes: 14 * MIB },
        { day: '2026-10-30', bytes: 14.4 * MIB },
        { day: '2026-10-31', bytes: 14.7 * MIB },
      ],
      bytesPerDay: 0.35 * MIB,
      daysToAmber: 1420,
      daysToRed: 2300,
      state: 'growing',
    },
    alerts: [],
    measuredAt: '2026-10-31T12:00:00Z',
    ...overrides,
  };
}

describe('SystemCapacitySection', () => {
  const system = { capacity: vi.fn(), dismissCapacityAlerts: vi.fn() };

  beforeEach(() => {
    localStorage.clear();
    system.capacity.mockReset().mockResolvedValue(report());
    system.dismissCapacityAlerts.mockReset().mockResolvedValue(undefined);
    TestBed.configureTestingModule({ providers: [{ provide: SystemApi, useValue: system }] });
  });

  afterEach(() => localStorage.clear());

  async function renderFixture(role: 'owner' | 'guest' = 'owner') {
    const session = TestBed.inject(SessionState);
    session.setToken('t', 600);
    session.setUser({ id: '1', email: 'a@b.c', displayName: 'Dono', role });
    const fixture = TestBed.createComponent(SystemCapacitySection);
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  async function render(role: 'owner' | 'guest' = 'owner'): Promise<HTMLElement> {
    return (await renderFixture(role)).nativeElement as HTMLElement;
  }

  it('replaces the accessible loading status with meters when the initial reading resolves', async () => {
    let finish!: (value: CapacityReport) => void;
    const reading = new Promise<CapacityReport>((resolve) => (finish = resolve));
    system.capacity.mockReturnValueOnce(reading);

    const fixture = await renderFixture();
    const root = fixture.nativeElement as HTMLElement;
    expect(system.capacity).toHaveBeenCalledTimes(1);
    expect(root.querySelector('[role="status"]')?.textContent?.trim()).toBe(
      'Carregando a capacidade…',
    );
    expect(root.querySelectorAll('[role="meter"]')).toHaveLength(0);

    finish(report());
    await reading;
    await fixture.whenStable();
    fixture.detectChanges();

    expect(root.querySelector('[role="status"]')).toBeNull();
    expect(root.querySelectorAll('[role="meter"]')).toHaveLength(3);
  });

  it('shows database, memory and month hours against their limits, with the band in words', async () => {
    const root = await render();
    const meters = Array.from(root.querySelectorAll<HTMLElement>('.meter'));
    expect(meters).toHaveLength(3);
    expect(meters[0].textContent).toContain('Dados');
    expect(meters[0].textContent).toContain('14,7 MB de 1 GB');
    expect(meters[0].textContent).toContain('1,4% · Folga');
    expect(meters[0].dataset['band']).toBe('green');
    expect(meters[1].textContent).toContain('180 MB de 512 MB');
    expect(meters[2].textContent).toContain('684 h de 750 h');
    // Um serviço sempre ligado usa quase todas as horas todo mês: é informação, não alarme.
    expect(meters[2].textContent).toContain('91% · Informativo');
    expect(meters[2].dataset['band']).toBe('neutral');
  });

  it('turns the month hours red, and says why, when more services push the projection past the limit', async () => {
    system.capacity.mockResolvedValue(
      report({
        server: {
          ...report().server,
          monthHours: 1000,
          hoursPercent: 133,
          hoursBand: 'red',
          hoursProjected: 1488,
          servicesInWorkspace: 2,
        },
      }),
    );
    const root = await render();
    const hours = root.querySelectorAll<HTMLElement>('.meter')[2];
    expect(hours.dataset['band']).toBe('red');
    expect(hours.textContent).toContain('133% · Crítico');
    expect(hours.textContent).toContain('× 2 serviços');
    expect(hours.textContent).toContain('Projeção do mês: 1488 h');
  });

  it('labels the estimated readings and says plainly what the app does not measure', async () => {
    const root = await render();
    expect(root.querySelectorAll('.meter .tag')).toHaveLength(3);
    expect(root.querySelector('.meter .tag')?.textContent?.trim()).toBe('Estimado');
    expect(root.textContent).toContain('Dias corridos × 24');
    expect(root.textContent).toContain('Não medido');
    expect(root.textContent).toContain('3 d 4 h');
  });

  it('gives each bar an accessible name and a value capped at 100', async () => {
    system.capacity.mockResolvedValue(
      report({ database: { ...report().database, percent: 130, band: 'red' } }),
    );
    const root = await render();
    const bars = Array.from(root.querySelectorAll<HTMLElement>('[role="meter"]'));
    expect(bars.map((bar) => bar.getAttribute('aria-label'))).toEqual([
      'Dados',
      'Memória',
      'Horas do Mês',
    ]);
    expect(bars[0].getAttribute('aria-valuenow')).toBe('100');
  });

  it('lists the largest tables and projects when the database reaches 50% and 80%', async () => {
    const root = await render();
    const tables = root.querySelectorAll('.tables li');
    expect(tables).toHaveLength(2);
    expect(tables[0].textContent).toContain('tv.command_audit');
    expect(tables[0].textContent).toContain('2,6 MB');
    const growth = root.textContent ?? '';
    expect(growth).toContain('+358,4 KB por dia');
    expect(growth).toContain('Chega a 50%');
    expect(growth).toContain('Mais de 2 anos');
    expect(root.querySelector('svg.spark polyline')).not.toBeNull();
  });

  it('asks for a few more days when there is too little history for a trend', async () => {
    system.capacity.mockResolvedValue(
      report({
        growth: {
          points: [{ day: '2026-10-31', bytes: 14.7 * MIB }],
          bytesPerDay: null,
          daysToAmber: null,
          daysToRed: null,
          state: 'few',
        },
      }),
    );
    const root = await render();
    expect(root.querySelector('.few')?.textContent).toContain('Poucos dados');
    expect(root.querySelector('svg.spark')).toBeNull();
    expect(root.textContent).not.toContain('Chega a 50%');
  });

  it('says there is no growth, and when a limit is already behind, instead of inventing a date', async () => {
    system.capacity.mockResolvedValue(
      report({
        growth: {
          points: [
            { day: '2026-10-30', bytes: 700 * MIB },
            { day: '2026-10-31', bytes: 700 * MIB },
          ],
          bytesPerDay: 0,
          daysToAmber: 0,
          daysToRed: null,
          state: 'flat',
        },
      }),
    );
    const root = await render();
    expect(root.querySelector('.rate')?.textContent).toContain('Sem crescimento');
    const when = Array.from(root.querySelectorAll('.when dd')).map((dd) => dd.textContent?.trim());
    expect(when).toEqual(['Já passou', 'Sem data']);
  });

  it('dismisses the displayed IDs and shows an alert from the refreshed report', async () => {
    system.capacity.mockResolvedValueOnce(
      report({
        alerts: [
          { id: 'a1', metric: 'hours', percent: 81, detectedAt: '2026-10-31T09:00:00Z' },
          { id: 'a2', metric: 'database', percent: 90, detectedAt: '2026-10-31T09:00:00Z' },
        ],
      }),
    );
    const fixture = await renderFixture();
    const root = fixture.nativeElement as HTMLElement;
    const alert = root.querySelector('.alert');
    expect(alert?.textContent).toContain('Capacidade em Risco');
    expect(alert?.textContent).toContain('Horas do Mês, Dados');

    system.capacity.mockResolvedValueOnce(
      report({
        alerts: [{ id: 'a3', metric: 'memory', percent: 88, detectedAt: '2026-10-31T09:10:00Z' }],
      }),
    );
    root.querySelector<HTMLButtonElement>('.alert button')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(system.dismissCapacityAlerts).toHaveBeenCalledTimes(1);
    expect(system.dismissCapacityAlerts).toHaveBeenCalledWith(['a1', 'a2']);
    expect(system.capacity).toHaveBeenCalledTimes(2);
    expect(root.querySelector('.alert .alert-text span')?.textContent?.trim()).toBe('Memória');
  });

  it('keeps the alerts and lets the owner retry when dismissal fails', async () => {
    system.capacity.mockResolvedValue(
      report({
        alerts: [
          { id: 'a1', metric: 'hours', percent: 81, detectedAt: '2026-10-31T09:00:00Z' },
          { id: 'a2', metric: 'database', percent: 90, detectedAt: '2026-10-31T09:00:00Z' },
        ],
      }),
    );
    const message =
      'O serviço de avisos está temporariamente indisponível. Tente novamente em instantes.';
    system.dismissCapacityAlerts.mockRejectedValueOnce(new CapacityAlertDismissalError(message));
    const fixture = await renderFixture();
    const root = fixture.nativeElement as HTMLElement;
    const button = root.querySelector<HTMLButtonElement>('.alert button')!;

    button.click();
    fixture.detectChanges();
    expect(button.disabled).toBe(true);

    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('.alert')?.textContent).toContain('Horas do Mês, Dados');
    expect(root.querySelector('.alert [role="alert"]')?.textContent?.trim()).toBe(message);
    expect(button.disabled).toBe(false);
    expect(system.capacity).toHaveBeenCalledTimes(1);

    system.capacity.mockResolvedValueOnce(report());
    button.click();
    fixture.detectChanges();
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(root.querySelector('.alert')?.textContent).toContain('Horas do Mês, Dados');
    expect(button.disabled).toBe(true);

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelector('.alert')).toBeNull();
    });
    expect(system.dismissCapacityAlerts.mock.calls).toEqual([[['a1', 'a2']], [['a1', 'a2']]]);
    expect(system.capacity).toHaveBeenCalledTimes(2);
  });

  it('shows an error when the reading fails, and no alert block', async () => {
    system.capacity.mockRejectedValue(new Error('boom'));
    const root = await render();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(
      'Não foi possível carregar a capacidade.',
    );
    expect(root.querySelector('.ui-notice.bad button')?.textContent?.trim()).toBe('Tentar de Novo');
    expect(root.querySelector('.meter')).toBeNull();
  });

  it('does not request anything for a guest', async () => {
    await render('guest');
    expect(system.capacity).not.toHaveBeenCalled();
  });
});
