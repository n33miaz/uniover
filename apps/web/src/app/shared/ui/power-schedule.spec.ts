import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { type PendingPowerOff, PowerSchedule, clockTime } from './power-schedule';

@Component({
  imports: [PowerSchedule],
  template: `
    <app-power-schedule
      [active]="active()"
      [canChoose]="canChoose()"
      [busy]="busy()"
      [now]="now()"
      [(chosen)]="chosen"
      (requested)="requested.push($event)"
      (cancelled)="cancelled = cancelled + 1"
    >
      <p class="note"></p>
    </app-power-schedule>
  `,
})
class Host {
  readonly active = signal<PendingPowerOff | null>(null);
  readonly canChoose = signal(true);
  readonly busy = signal(false);
  readonly now = signal(Date.now());
  readonly chosen = signal<Date | null>(null);
  readonly requested: Date[] = [];
  cancelled = 0;
}

describe('PowerSchedule', () => {
  const NOW = new Date(2026, 10, 7, 21, 0, 0);
  let fixture: ReturnType<typeof TestBed.createComponent<Host>>;
  let host: Host;
  let root: HTMLElement;

  const button = (name: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === name,
    );
  const tap = (name: string) => {
    button(name)!.click();
    fixture.detectChanges();
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
    root = fixture.nativeElement;
  });
  afterEach(() => vi.useRealTimers());

  it('starts closed, opens on tap and keeps what is put inside at the end', () => {
    const toggle = root.querySelector<HTMLButtonElement>('.schedule-toggle')!;
    const body = root.querySelector('.opt-body')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(body.hasAttribute('inert')).toBe(true);
    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(body.hasAttribute('inert')).toBe(false);
    expect(root.querySelector('.opt-inner')!.lastElementChild!.className).toBe('note');
  });

  it('moves the clock with the row and with the schedule, and brings it back', () => {
    const clock = root.querySelector<HTMLElement>('app-schedule-clock')!;
    const state = () => [
      clock.classList.contains('active'),
      clock.style.getPropertyValue('--half-hours'),
    ];
    const toggle = root.querySelector<HTMLButtonElement>('.schedule-toggle')!;
    const setActive = (active: PendingPowerOff | null) => {
      host.active.set(active);
      fixture.detectChanges();
    };
    expect(state()).toEqual([false, '0']);
    toggle.click();
    fixture.detectChanges();
    expect(state()).toEqual([false, '1']);
    setActive({ at: new Date(2026, 10, 7, 22, 0, 0).toISOString(), cancellable: true });
    expect(state()).toEqual([true, '2']);
    setActive(null);
    expect(state()).toEqual([false, '1']);
    toggle.click();
    fixture.detectChanges();
    expect(state()).toEqual([false, '0']);
  });

  it('proposes a ready time and asks for it only on the confirm button', () => {
    tap('1 h');
    expect(button('1 h')!.getAttribute('aria-pressed')).toBe('true');
    expect(host.requested).toEqual([]);
    tap('Agendar para 22:00');
    expect(host.requested).toEqual([new Date(2026, 10, 7, 22, 0, 0)]);
  });

  it('takes an hour that already passed today as tomorrow', () => {
    tap('Escolher horário');
    expect(host.chosen()).toEqual(new Date(2026, 10, 7, 22, 0, 0));
    const field = root.querySelector<HTMLInputElement>('#power-day-time')!;
    field.value = '20:30';
    field.dispatchEvent(new Event('change'));
    expect(host.chosen()).toEqual(new Date(2026, 10, 8, 20, 30, 0));
  });

  it('forgets the mark of the choice when whoever uses it clears the time', () => {
    tap('15 min');
    host.chosen.set(null);
    fixture.detectChanges();
    expect(button('15 min')!.getAttribute('aria-pressed')).toBe('false');
    expect(root.querySelector('.schedule-confirm')).toBeNull();
  });

  it('shows the hour and the time left, renewed by the clock it is given, and cancels', () => {
    host.active.set({ at: new Date(2026, 10, 7, 22, 5, 0).toISOString(), cancellable: true });
    host.now.set(NOW.getTime());
    fixture.detectChanges();
    expect(root.querySelector('.schedule-active > span')!.textContent).toBe('Desliga às 22:05');
    expect(root.querySelector('.left')!.textContent).toBe('em 1 h 5 min');
    host.now.set(NOW.getTime() + 40 * 60_000);
    fixture.detectChanges();
    expect(root.querySelector('.left')!.textContent).toBe('em 25 min');
    tap('Cancelar agendamento');
    expect(host.cancelled).toBe(1);
  });

  it('shows the date too when the shutdown comes after midnight', () => {
    host.active.set({ at: new Date(2026, 10, 8, 0, 15, 0).toISOString(), cancellable: true });
    fixture.detectChanges();
    expect(root.querySelector('.schedule-active > span')!.textContent).toBe(
      'Desliga às 08/11/2026, 00:15',
    );
  });

  it('offers no time without somebody to keep it, and nothing to touch while a request is out', () => {
    host.active.set({ at: new Date(2026, 10, 7, 22, 0, 0).toISOString(), cancellable: true });
    host.busy.set(true);
    fixture.detectChanges();
    expect(button('Cancelar agendamento')!.disabled).toBe(true);
    expect(button('15 min')!.disabled).toBe(true);
    host.canChoose.set(false);
    fixture.detectChanges();
    expect(root.querySelector('.chips')).toBeNull();
  });

  it('writes only the hour of a moment', () => {
    expect(clockTime(new Date(2026, 10, 7, 7, 5, 0))).toBe('07:05');
  });

  it('formats remaining as exact hour when rest is zero (em 1 h)', () => {
    host.active.set({ at: new Date(2026, 10, 7, 22, 0, 0).toISOString(), cancellable: true });
    host.now.set(new Date(2026, 10, 7, 21, 0, 0).getTime());
    fixture.detectChanges();
    expect(root.querySelector('.left')!.textContent).toBe('em 1 h');
  });

  it('omits the left label when now reaches or passes active.at', () => {
    host.active.set({ at: new Date(2026, 10, 7, 22, 0, 0).toISOString(), cancellable: true });
    host.now.set(new Date(2026, 10, 7, 22, 0, 0).getTime());
    fixture.detectChanges();
    expect(root.querySelector('.left')).toBeNull();
    host.now.set(new Date(2026, 10, 7, 22, 5, 0).getTime());
    fixture.detectChanges();
    expect(root.querySelector('.left')).toBeNull();
  });

  it('disables cancel action when active is not cancellable', () => {
    host.active.set({ at: new Date(2026, 10, 7, 22, 0, 0).toISOString(), cancellable: false });
    fixture.detectChanges();
    const cancelBtn = button('Cancelar agendamento')!;
    expect(cancelBtn.disabled).toBe(true);
    cancelBtn.click();
    expect(host.cancelled).toBe(0);
  });

  it('keeps custom time on today when the chosen time is later today', () => {
    tap('Escolher horário');
    expect(host.chosen()).toEqual(new Date(2026, 10, 7, 22, 0, 0));
    const field = root.querySelector<HTMLInputElement>('#power-day-time')!;
    field.value = '21:30';
    field.dispatchEvent(new Event('change'));
    expect(host.chosen()).toEqual(new Date(2026, 10, 7, 21, 30, 0));
  });

  it('does not overwrite chosen with Invalid Date for empty or invalid time input', () => {
    tap('Escolher horário');
    const initialChosen = host.chosen()!;
    const field = root.querySelector<HTMLInputElement>('#power-day-time')!;
    field.value = '';
    field.dispatchEvent(new Event('change'));
    expect(host.chosen()).toBe(initialChosen);
    field.value = 'not-a-time';
    field.dispatchEvent(new Event('change'));
    expect(host.chosen()).toBe(initialChosen);
  });
});
