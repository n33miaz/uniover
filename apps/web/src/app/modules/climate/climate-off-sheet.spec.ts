import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { PowerSchedule } from '../../shared/ui/power-schedule';
import { ClimateStore } from './climate-store';
import { makeUnit } from './climate-test-kit';
import { ClimateOffSheet } from './climate-off-sheet';
import type { ClimateUnit } from './climate-types';

const NOW = Date.parse('2026-01-01T12:00:00Z');

describe('ClimateOffSheet', () => {
  let store: {
    units: WritableSignal<readonly ClimateUnit[]>;
    change: ReturnType<typeof vi.fn<ClimateStore['change']>>;
    turnAllOff: ReturnType<typeof vi.fn<ClimateStore['turnAllOff']>>;
    schedule: ReturnType<typeof vi.fn<ClimateStore['schedule']>>;
  };

  beforeEach(() => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    };
    vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (
      this: HTMLDialogElement,
    ) {
      this.setAttribute('open', '');
    });
    vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (
      this: HTMLDialogElement,
    ) {
      this.removeAttribute('open');
    });

    store = {
      units: signal([makeUnit('living-room')]),
      change: vi.fn<ClimateStore['change']>().mockResolvedValue(null),
      turnAllOff: vi.fn<ClimateStore['turnAllOff']>().mockResolvedValue(null),
      schedule: vi.fn<ClimateStore['schedule']>().mockResolvedValue(null),
    };
    TestBed.configureTestingModule({
      providers: [{ provide: ClimateStore, useValue: store }],
    });
  });

  afterEach(() => vi.restoreAllMocks());

  async function render(unit = makeUnit('living-room')) {
    const fixture = TestBed.createComponent(ClimateOffSheet);
    fixture.componentRef.setInput('unit', unit);
    fixture.componentRef.setInput('now', NOW);
    const closed = vi.fn();
    fixture.componentInstance.closed.subscribe(closed);
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement, closed };
  }

  it('shows the all row only when more than one unit is on and omits unavailable schedules', async () => {
    let { el } = await render();
    expect(el.querySelector('[name="all"]')).toBeNull();

    store.units.set([
      makeUnit('living-room'),
      makeUnit('bedroom'),
      makeUnit('off-room', { state: { power: false } }),
    ]);
    const twoOn = await render();
    el = twoOn.el;
    expect(el.querySelector('[name="all"]')).not.toBeNull();

    const withoutTimer = await render(makeUnit('no-timer', { can: { offTimer: false } }));
    expect(withoutTimer.el.querySelector('app-power-schedule')).toBeNull();
  });

  it('turns off one unit and closes after a successful request', async () => {
    const { el, closed } = await render();
    el.querySelector<HTMLButtonElement>('[name="now"] button')!.click();

    await Promise.resolve();
    await Promise.resolve();
    expect(store.change).toHaveBeenCalledExactlyOnceWith('living-room', { power: false });
    expect(el.querySelector('dialog')?.open).toBe(false);
    expect(closed).toHaveBeenCalledOnce();
  });

  it('keeps the sheet open and shows the error when turning off fails', async () => {
    store.change.mockResolvedValue('Could not turn off the unit.');
    const { fixture, el, closed } = await render();
    el.querySelector<HTMLButtonElement>('[name="now"] button')!.click();

    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
    expect(el.querySelector('dialog')?.open).toBe(true);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain(
      'Could not turn off the unit.',
    );
    expect(closed).not.toHaveBeenCalled();
  });

  it('turns all units off and closes after a successful request', async () => {
    store.units.set([makeUnit('living-room'), makeUnit('bedroom')]);
    const { el, closed } = await render();
    el.querySelector<HTMLButtonElement>('[name="all"] button')!.click();

    await Promise.resolve();
    await Promise.resolve();
    expect(store.turnAllOff).toHaveBeenCalledOnce();
    expect(el.querySelector('dialog')?.open).toBe(false);
    expect(closed).toHaveBeenCalledOnce();
  });

  it.each([
    [-5, 1],
    [30, 30],
    [1500, 1440],
  ])(
    'clamps a requested timer of %i minutes to %i',
    async (requestedMinutes, expectedMinutes) => {
      const { fixture, el } = await render();
      const schedule = fixture.debugElement.query(By.directive(PowerSchedule))
        .componentInstance as PowerSchedule;
      schedule.chosen.set(new Date(Date.now() + requestedMinutes * 60_000));
      fixture.detectChanges();
      el.querySelector<HTMLButtonElement>('.schedule-confirm')!.click();

      await Promise.resolve();
      await Promise.resolve();
      expect(store.schedule).toHaveBeenCalledExactlyOnceWith('living-room', expectedMinutes);
    },
  );

  it('cancels the active timer', async () => {
    const unit = makeUnit('living-room', { state: { offInMinutes: 30 } });
    const { fixture, el } = await render(unit);
    const schedule = fixture.debugElement.query(By.directive(PowerSchedule))
      .componentInstance as PowerSchedule;
    schedule.cancelled.emit();

    await Promise.resolve();
    await Promise.resolve();
    expect(store.schedule).toHaveBeenCalledExactlyOnceWith('living-room', null);
    expect(el.querySelector('dialog')?.open).toBe(true);
  });
});
