import { TestBed } from '@angular/core/testing';
import type { LocalCalendarEntry } from '../data/calendar/calendar-entry';
import { CalendarDayDetail } from './calendar-day-detail';
import type { Workout } from './week-calendar-model';

const workout = (overrides: Partial<Workout> = {}): Workout => ({
  sessionId: 's1',
  dayKey: '2026-10-20',
  name: 'Treino A',
  sets: 16,
  volumeKg: 1234.5,
  ...overrides,
});

const entry = (overrides: Partial<LocalCalendarEntry> = {}): LocalCalendarEntry => ({
  id: '2026-10-20',
  dayKey: '2026-10-20',
  absent: false,
  note: '',
  updatedAt: 1_760_000_000_000,
  clientUpdatedAt: 1_760_000_000_000,
  deletedAt: null,
  ...overrides,
});

function createComponent(
  options: {
    heading?: string;
    entry?: LocalCalendarEntry | null;
    workouts?: readonly Workout[];
  } = {},
) {
  const fixture = TestBed.createComponent(CalendarDayDetail);
  fixture.componentRef.setInput('heading', options.heading ?? 'Ter, 20 de out');
  fixture.componentRef.setInput('entry', options.entry ?? null);
  fixture.componentRef.setInput('workouts', options.workouts ?? []);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const workoutsOpened: Workout[] = [];
  fixture.componentInstance.workoutOpened.subscribe((w) => workoutsOpened.push(w));
  return { fixture, el, workoutsOpened };
}

const textOf = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim();

describe('CalendarDayDetail', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({});
  });

  describe('heading', () => {
    it('renders the provided heading', () => {
      const { el } = createComponent({ heading: 'Qua, 21 de out' });

      expect(textOf(el.querySelector('h3'))).toBe('Qua, 21 de out');
    });

    it('updates when the heading input changes', () => {
      const { fixture, el } = createComponent({ heading: 'Ter, 20 de out' });

      expect(textOf(el.querySelector('h3'))).toBe('Ter, 20 de out');

      fixture.componentRef.setInput('heading', 'Qui, 22 de out');
      fixture.detectChanges();

      expect(textOf(el.querySelector('h3'))).toBe('Qui, 22 de out');
    });
  });

  describe('note', () => {
    it('does not render when there is no entry', () => {
      const { el } = createComponent({ entry: null });

      expect(el.querySelector('.day-note')).toBeNull();
    });

    it('does not render when the entry has no note', () => {
      const { el } = createComponent({ entry: entry({ note: '' }) });

      expect(el.querySelector('.day-note')).toBeNull();
    });

    it('renders the note with the label', () => {
      const { el } = createComponent({ entry: entry({ note: 'Dormi pouco' }) });

      expect(textOf(el.querySelector('.day-note'))).toBe('Nota: Dormi pouco');
    });

    it('updates when the entry note changes', () => {
      const { fixture, el } = createComponent({ entry: entry({ note: 'Primeira nota' }) });

      expect(textOf(el.querySelector('.day-note'))).toBe('Nota: Primeira nota');

      fixture.componentRef.setInput('entry', entry({ note: 'Nova nota' }));
      fixture.detectChanges();

      expect(textOf(el.querySelector('.day-note'))).toBe('Nota: Nova nota');
    });
  });

  describe('absence', () => {
    it('does not render when there is no entry', () => {
      const { el } = createComponent({ entry: null });

      expect(el.querySelectorAll('.day-note')).toHaveLength(0);
    });

    it('does not render when the entry is not absent', () => {
      const { el } = createComponent({ entry: entry({ absent: false }) });

      expect(el.querySelectorAll('.day-note')).toHaveLength(0);
    });

    it('renders the absence label when the entry is absent', () => {
      const { el } = createComponent({ entry: entry({ absent: true }) });

      expect(textOf(el.querySelector('.day-note'))).toBe('Ausência planejada');
    });

    it('shows both note and absence when both are present', () => {
      const { el } = createComponent({
        entry: entry({ note: 'Viagem', absent: true }),
      });

      const notes = el.querySelectorAll('.day-note');
      expect(notes.length).toBe(2);
      expect(textOf(notes[0])).toBe('Nota: Viagem');
      expect(textOf(notes[1])).toBe('Ausência planejada');
    });
  });

  describe('workout list', () => {
    it('shows the empty message when there are no workouts', () => {
      const { el } = createComponent({ workouts: [] });

      expect(textOf(el.querySelector('p'))).toBe('Nenhum treino registrado neste dia.');
      expect(el.querySelector('ul')).toBeNull();
    });

    it('renders a single workout with formatted sets and volume', () => {
      const { el } = createComponent({
        workouts: [workout({ name: 'Treino A', sets: 1, volumeKg: 40 })],
      });

      const row = el.querySelector('.ui-row');
      expect(row).not.toBeNull();
      expect(textOf(row?.querySelector('.ui-row-title'))).toBe('Treino A');
      expect(textOf(row?.querySelector('.ui-row-sub'))).toBe('1 série · 40 kg de volume');
    });

    it('uses plural for multiple sets', () => {
      const { el } = createComponent({ workouts: [workout({ sets: 3, volumeKg: 120 })] });

      expect(textOf(el.querySelector('.ui-row-sub'))).toBe('3 séries · 120 kg de volume');
    });

    it('formats volume with two decimals', () => {
      const { el } = createComponent({ workouts: [workout({ volumeKg: 1234.567 })] });

      expect(textOf(el.querySelector('.ui-row-sub'))).toContain('1.234,57 kg');
    });

    it('renders multiple workouts', () => {
      const { el } = createComponent({
        workouts: [
          workout({ name: 'Treino A', sets: 16, volumeKg: 1234.5 }),
          workout({ name: 'Treino B', sets: 12, volumeKg: 987.3 }),
        ],
      });

      const rows = el.querySelectorAll('.ui-row');
      expect(rows.length).toBe(2);
      expect(textOf(rows[0].querySelector('.ui-row-title'))).toBe('Treino A');
      expect(textOf(rows[1].querySelector('.ui-row-title'))).toBe('Treino B');
    });

    it('updates when the workouts input changes', () => {
      const { fixture, el } = createComponent({ workouts: [workout({ name: 'Treino A' })] });

      expect(el.querySelectorAll('.ui-row').length).toBe(1);

      fixture.componentRef.setInput('workouts', [
        workout({ name: 'Treino A' }),
        workout({ name: 'Treino B' }),
      ]);
      fixture.detectChanges();

      expect(el.querySelectorAll('.ui-row').length).toBe(2);
    });
  });

  describe('workoutOpened output', () => {
    it('emits the workout when a row is clicked', () => {
      const w = workout({ name: 'Treino A', sessionId: 's1' });
      const { el, workoutsOpened } = createComponent({ workouts: [w] });

      el.querySelector<HTMLButtonElement>('.ui-row')?.click();

      expect(workoutsOpened).toEqual([w]);
    });

    it('emits the correct workout when multiple are present', () => {
      const w1 = workout({ name: 'Treino A', sessionId: 's1' });
      const w2 = workout({ name: 'Treino B', sessionId: 's2' });
      const { el, workoutsOpened } = createComponent({ workouts: [w1, w2] });

      const rows = el.querySelectorAll<HTMLButtonElement>('.ui-row');
      rows[1]?.click();

      expect(workoutsOpened).toEqual([w2]);
    });

    it('emits each time a workout is clicked', () => {
      const w = workout({ name: 'Treino A' });
      const { el, workoutsOpened } = createComponent({ workouts: [w] });

      el.querySelector<HTMLButtonElement>('.ui-row')?.click();
      el.querySelector<HTMLButtonElement>('.ui-row')?.click();

      expect(workoutsOpened).toHaveLength(2);
      expect(workoutsOpened[0]).toBe(w);
      expect(workoutsOpened[1]).toBe(w);
    });
  });

  describe('formatVolume and formatSets via template', () => {
    it('formats volume with "kg" suffix and two decimals via workout row', () => {
      const { el } = createComponent({ workouts: [workout({ sets: 1, volumeKg: 40 })] });

      expect(textOf(el.querySelector('.ui-row-sub'))).toBe('1 série · 40 kg de volume');
    });

    it('formats volume with one decimal via workout row', () => {
      const { el } = createComponent({ workouts: [workout({ sets: 1, volumeKg: 42.5 })] });

      expect(textOf(el.querySelector('.ui-row-sub'))).toBe('1 série · 42,5 kg de volume');
    });

    it('formats volume with two decimals via workout row', () => {
      const { el } = createComponent({ workouts: [workout({ volumeKg: 1234.567 })] });

      expect(textOf(el.querySelector('.ui-row-sub'))).toContain('1.234,57 kg de volume');
    });

    it('uses singular "série" for one set via workout row', () => {
      const { el } = createComponent({ workouts: [workout({ sets: 1 })] });

      expect(textOf(el.querySelector('.ui-row-sub'))).toContain('1 série');
    });

    it('uses plural "séries" for zero sets via workout row', () => {
      const { el } = createComponent({ workouts: [workout({ sets: 0 })] });

      expect(textOf(el.querySelector('.ui-row-sub'))).toContain('0 séries');
    });

    it('uses plural "séries" for multiple sets via workout row', () => {
      const { el } = createComponent({ workouts: [workout({ sets: 3 })] });

      expect(textOf(el.querySelector('.ui-row-sub'))).toContain('3 séries');
    });
  });
});
