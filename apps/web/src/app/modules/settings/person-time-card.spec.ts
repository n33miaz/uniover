import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { PeopleApi, PersonTime } from './people-api';
import { PersonTimeCard } from './person-time-card';
import { WEEK } from './usage-limits';
import { moduleUsage, personTime } from './usage-test-kit';

const PC = moduleUsage('pc', {
  measured: false,
  limits: [{ day: 'sunday', minutes: null, hours: [{ from: '10:00', to: '12:00' }] }],
});
const allWeek = (minutes: number | null, hours: object[] = []) =>
  WEEK.map((day) => ({ day, minutes, hours }));

describe('PersonTimeCard', () => {
  const api = { setLimits: vi.fn(), giveMinutes: vi.fn() };

  beforeEach(() => {
    api.setLimits.mockReset().mockResolvedValue(personTime());
    api.giveMinutes.mockReset().mockResolvedValue(personTime());
    TestBed.configureTestingModule({ providers: [{ provide: PeopleApi, useValue: api }] });
  });

  async function render(tv = moduleUsage('tv'), shown = tv) {
    const fixture = TestBed.createComponent(PersonTimeCard);
    fixture.componentRef.setInput('personId', 'g1');
    fixture.componentRef.setInput('time', personTime(tv, PC));
    fixture.componentRef.setInput('usage', shown);
    const changed: PersonTime[] = [];
    fixture.componentInstance.changed.subscribe((time) => changed.push(time));
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const button = (text: string) =>
      Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
    const press = async (text: string) => {
      button(text)!.click();
      await fixture.whenStable();
    };
    const type = async (selector: string, value: string, event = 'input') => {
      const field = el.querySelector<HTMLInputElement>(selector)!;
      field.value = value;
      field.dispatchEvent(new Event(event));
      await fixture.whenStable();
    };
    return { fixture, el, button, press, type, changed };
  }

  it('starts with no limit, and a ready choice holds at the touch, keeping the other module', async () => {
    const { el, button, press, changed } = await render();
    expect(el.querySelector('.in-force')?.textContent).toBe('Sem limite');
    expect(button('Sem Limite')?.getAttribute('aria-pressed')).toBe('true');
    await press('2 h por dia');
    expect(api.setLimits).toHaveBeenCalledWith('g1', [
      { module: 'module:tv', days: allWeek(120) },
      { module: 'module:pc', days: PC.limits },
    ]);
    expect(changed).toHaveLength(1);
    expect(el.textContent).toContain('Limite salvo.');
  });

  it('says what is in force and takes the limit away', async () => {
    const tv = moduleUsage('tv', {
      limits: allWeek(120, [{ from: '08:00', to: '22:00' }]) as never,
    });
    const { el, button, press } = await render(tv);
    expect(el.querySelector('.in-force')?.textContent).toBe('2 h por dia, das 8h às 22h');
    expect(button('2 h por dia')?.getAttribute('aria-pressed')).toBe('true');
    await press('Sem Limite');
    expect(api.setLimits).toHaveBeenCalledWith('g1', [{ module: 'module:pc', days: PC.limits }]);
  });

  it('adjusts one day of the week, with hours until midnight', async () => {
    const { press, type, button } = await render();
    expect(button('Salvar')?.disabled).toBe(true);
    await press('Por Dia da Semana');
    await type('#module-tvsaturday-minutes', '90');
    await press('Salvar');
    expect(api.setLimits.mock.calls[0][1][0]).toEqual({
      module: 'module:tv',
      days: [{ day: 'saturday', minutes: 90, hours: [] }],
    });
  });

  it('adds hours, reads midnight as the end of the day, and does not save what the server refuses', async () => {
    const { el, press, type, button } = await render();
    await press('Adicionar Horário');
    await type('#module-tvmonday0-to', '07:00', 'change');
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('termina depois de começar');
    expect(button('Salvar')?.disabled).toBe(true);
    await type('#module-tvmonday0-to', '00:00', 'change');
    await press('Salvar');
    expect(api.setLimits.mock.calls[0][1][0].days).toEqual(
      allWeek(null, [{ from: '08:00', to: '24:00' }]),
    );
  });

  it('gives more time only when there are minutes to add to', async () => {
    expect((await render()).el.querySelector('.extra')).toBeNull();
    const { el, press } = await render(
      moduleUsage('tv', {
        limits: allWeek(60) as never,
        minutesUsedToday: 45,
        minutesLeftToday: 15,
      }),
    );
    expect(el.textContent).toContain('Hoje: 45 min. Restam 15 min.');
    await press('+30 min');
    expect(api.giveMinutes).toHaveBeenCalledWith('g1', 'module:tv', 30);
    expect(el.textContent).toContain('Mais 30 min hoje.');
  });

  it('offers only the hours while the minutes of the module are not counted', async () => {
    const { el, button } = await render(moduleUsage('tv'), PC);
    expect(el.textContent).toContain('ainda não são contados');
    expect(button('1 h por dia')).toBeUndefined();
    expect(el.querySelector('input[type="number"]')).toBeNull();
    expect(button('Adicionar Horário')).toBeDefined();
  });

  it('explains a refusal and changes nothing', async () => {
    api.setLimits.mockRejectedValue(
      new HttpErrorResponse({
        status: 403,
        error: { type: 'https://uniover.app/problems/person-protected' },
      }),
    );
    const { el, press, changed } = await render();
    await press('1 h por dia');
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Só o dono');
    expect(changed).toHaveLength(0);
  });
});
