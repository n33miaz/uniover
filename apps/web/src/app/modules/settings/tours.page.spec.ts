import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ClimateAvailability } from '../../core/modules/climate-availability';
import { PcAvailability } from '../../core/modules/pc-availability';
import { VacuumAvailability } from '../../core/modules/vacuum-availability';
import { AccountRole, SessionState } from '../../core/session/session-state';
import { DEFAULT_TOUR_CONFIG, TOUR_CONFIG } from '../../shared/ui/tour/tour-step';
import { TourService } from '../../shared/ui/tour/tour.service';
import { ToursPage } from './tours.page';

describe('ToursPage', () => {
  const role = signal<AccountRole | null>('owner');
  const permissions = signal<readonly string[] | null>([]);
  const pc = signal(true);
  const climate = signal(false);
  const refresh = vi.fn(() => Promise.resolve(true));
  const requestIn = vi.fn();

  beforeEach(() => {
    role.set('owner');
    permissions.set([]);
    pc.set(true);
    climate.set(false);
    refresh.mockClear();
    requestIn.mockClear();
  });

  async function render(enabled = true) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: '**', children: [] }]),
        { provide: SessionState, useValue: { role, knownPermissions: permissions } },
        { provide: PcAvailability, useValue: { available: pc, refresh } },
        { provide: ClimateAvailability, useValue: { available: climate } },
        { provide: VacuumAvailability, useValue: { available: () => false } },
        { provide: TourService, useValue: { requestIn } },
        { provide: TOUR_CONFIG, useValue: { ...DEFAULT_TOUR_CONFIG, enabled } },
      ],
    });
    const fixture = TestBed.createComponent(ToursPage);
    await fixture.whenStable();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }
  const rows = (el: HTMLElement) =>
    Array.from(el.querySelectorAll('a')).map((a) => [
      a.textContent?.trim(),
      a.getAttribute('href'),
    ]);

  it('lists each tour with the way to its area, and how long one takes', async () => {
    const { el } = await render();
    expect(rows(el)).toEqual([
      ['Controle da TV', '/tv'],
      ['Controle do PC', '/pc'],
      ['Treino', '/treino'],
    ]);
    const hint = el.querySelector(`#${el.querySelector('ul')!.getAttribute('aria-describedby')}`);
    expect(hint?.textContent?.trim()).toBe('Menos de 20 segundos cada.');
  });

  it.each([
    ['Controle da TV', 'tv'],
    ['Controle do PC', 'pc'],
    ['Treino', 'treino'],
  ])('asks for the tour of the row tapped: %s', async (title, area) => {
    const { el } = await render();
    Array.from(el.querySelectorAll('a'))
      .find((a) => a.textContent?.trim() === title)!
      .click();
    expect(requestIn.mock.calls).toEqual([[area]]);
  });

  it('asks for the tour of the air, once the account has it', async () => {
    climate.set(true);
    const { el } = await render();
    expect(rows(el).at(-1)).toEqual(['Controle do Ar', '/ar']);
    Array.from(el.querySelectorAll('a')).at(-1)!.click();
    expect(requestIn.mock.calls).toEqual([['ar']]);
  });

  it('shows a guest only the areas they may open, and does not ask about the PC of the others', async () => {
    role.set('guest');
    permissions.set(['module:training']);
    const { el } = await render();
    expect(rows(el)).toEqual([['Treino', '/treino']]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('leaves the PC out until the account has one, and asks for it on opening', async () => {
    pc.set(false);
    const { fixture, el } = await render();
    expect(rows(el).map(([title]) => title)).toEqual(['Controle da TV', 'Treino']);
    expect(refresh).toHaveBeenCalledTimes(1);
    pc.set(true);
    await fixture.whenStable();
    expect(rows(el)).toHaveLength(3);
  });

  it('lists nothing with the tours turned off', async () => {
    const { el } = await render(false);
    expect(rows(el)).toEqual([]);
    expect(el.textContent?.trim()).toBe('');
  });
});
