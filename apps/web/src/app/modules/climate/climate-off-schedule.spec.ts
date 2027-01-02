import { TestBed } from '@angular/core/testing';
import { ClimateOffSchedule } from './climate-off-schedule';
import { makeUnit } from './climate-test-kit';

const NOW = new Date(2027, 0, 2, 20, 30);

describe('ClimateOffSchedule', () => {
  beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ['Date'] }));
  afterEach(() => vi.useRealTimers());

  async function render(unit = makeUnit('Sala')) {
    const fixture = TestBed.createComponent(ClimateOffSchedule);
    fixture.componentRef.setInput('unit', unit);
    fixture.componentRef.setInput('now', NOW.getTime());
    const requested = vi.fn<(at: Date) => void>();
    const cancelled = vi.fn();
    fixture.componentInstance.requested.subscribe(requested);
    fixture.componentInstance.cancelled.subscribe(cancelled);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const text = (selector: string) =>
      el.querySelector(selector)?.textContent?.replaceAll('\u00a0', ' ').trim();
    const touch = async (name: string) => {
      [...el.querySelectorAll('button')]
        .find((button) => (button.ariaLabel ?? button.textContent).trim() === name)!
        .click();
      await fixture.whenStable();
    };
    const type = async (kind: string, value: string) => {
      const field = el.querySelector<HTMLInputElement>(`[type=${kind}]`)!;
      field.value = value;
      field.dispatchEvent(new Event('input'));
      await fixture.whenStable();
    };
    const confirm = () => el.querySelector<HTMLButtonElement>('.confirm');
    return { fixture, el, text, touch, type, confirm, requested, cancelled };
  }

  const whole = () =>
    makeUnit('Quarto', {
      controls: [
        {
          id: 'offTimer',
          kind: 'timer',
          place: 'time',
          label: 'x',
          value: null,
          max: 420,
          step: 60,
        },
      ],
    });

  it('names the unit and sends a ready time with one touch', async () => {
    const { text, touch, requested } = await render();
    expect(text('h3')).toContain('Sala');
    await touch('2 h');
    expect(requested).toHaveBeenCalledExactlyOnceWith(new Date(2027, 0, 2, 22, 30));
  });

  it('says in words when the hours end, and refuses what does not fit', async () => {
    const { text, touch, type, confirm, requested } = await render();
    await touch('Daqui a X Horas');
    expect(text('.result')).toContain('Desliga hoje às 23:30');
    await touch('Mais uma hora');
    expect(text('.result')).toContain('Desliga amanhã às 0:30');
    await type('number', '25');
    expect(text('.result')).toBe('Use de 1 a 24 horas.');
    expect(confirm()!.disabled).toBe(true);
    await type('number', '5');
    confirm()!.click();
    expect(requested).toHaveBeenCalledExactlyOnceWith(new Date(2027, 0, 3, 1, 30));
  });

  it('takes a day and an hour', async () => {
    const { text, touch, type, confirm, requested } = await render();
    await touch('Até Data e Hora');
    expect(text('.result')).toContain('Desliga hoje às 22:30');
    await type('date', '2027-01-03');
    await type('time', '07:00');
    expect(text('.result')).toContain('Desliga amanhã às 7:00');
    confirm()!.click();
    expect(requested).toHaveBeenCalledExactlyOnceWith(new Date(2027, 0, 3, 7));
  });

  it('does not send a time that passed while the sheet was open', async () => {
    const { fixture, text, touch, type, confirm, requested } = await render();
    await touch('Até Data e Hora');
    await type('time', '20:31');
    vi.setSystemTime(new Date(2027, 0, 2, 20, 32));
    confirm()!.click();
    await fixture.whenStable();
    expect(requested).not.toHaveBeenCalled();
    expect(text('.result')).toBe('Essa hora já passou. Escolha outra.');
  });

  it('shows the time that is set, and offers to change or cancel it', async () => {
    const readAt = NOW.toISOString();
    const { fixture, el, text, touch, cancelled } = await render(
      makeUnit('Sala', { state: { offInMinutes: 180, readAt } }),
    );
    expect(text('.set')).toContain('Desliga hoje às 23:30');
    expect(text('.set')).toContain('Sala · em 3 h');
    expect(el.querySelector('.time')).toBeNull();
    await touch('Mudar');
    await touch('Daqui a X Horas');
    expect(el.querySelector('.own')).not.toBeNull();
    fixture.componentInstance.settle();
    await fixture.whenStable();
    expect(el.querySelector('.time')).toBeNull();
    await touch('Cancelar');
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it('offers only what a unit of whole hours counts', async () => {
    const { el, text, touch, type } = await render(whole());
    expect([...el.querySelectorAll('.time')].map((one) => one.textContent.trim())).toEqual([
      '1 h',
      '2 h',
      '4 h',
      'Daqui a X Horas',
      'Até Data e Hora',
    ]);
    await touch('Até Data e Hora');
    await type('time', '23:10');
    expect(text('.result')).toContain('Desliga hoje às 23:30');
    expect(text('.result')).toContain('Este ar só conta horas inteiras.');
  });

  it('says that a unit has no timer of its own', async () => {
    const { el, text } = await render(makeUnit('Sala', { can: { offTimer: false } }));
    expect(text('.note')).toContain('Este ar não tem timer próprio');
    expect(el.querySelector('button')).toBeNull();
  });
});
