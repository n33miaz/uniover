import { calendarDay } from './week-calendar-model';
import {
  dayLabelText,
  fullDateText,
  goalCountText,
  goalNoteText,
  monthCountText,
  monthNameText,
  remainingText,
  streakText,
  weekDayLabelText,
  weekdays,
} from './week-calendar-text';

const tuesday = calendarDay({ year: 2026, month: 10, day: 20 });

describe('calendar dates', () => {
  it('starts the week on sunday', () => {
    expect(weekdays).toEqual(['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb']);
  });

  it('names the month and the full day with a capital letter', () => {
    expect(monthNameText({ year: 2026, month: 1 })).toBe('Janeiro de 2026');
    expect(fullDateText('2026-10-20')).toBe('Terça-feira, 20 de outubro de 2026');
  });
});

describe('dayLabelText', () => {
  it('says whether the day has a workout', () => {
    expect(dayLabelText(tuesday, true)).toBe('terça-feira, 20 de outubro de 2026, treino feito');
    expect(dayLabelText(tuesday, false)).toBe('terça-feira, 20 de outubro de 2026, sem treino');
  });
});

describe('weekDayLabelText', () => {
  it.each([
    ['absent', 0, 'ter 20, ausência planejada'],
    ['planned', 0, 'ter 20, treino planejado'],
    ['rest', 0, 'ter 20, descanso'],
    ['today', 0, 'ter 20, sem treino'],
    ['empty', 0, 'ter 20, sem treino'],
    ['done', 1, 'ter 20, 1 treino'],
    ['done', 2, 'ter 20, 2 treinos'],
  ] as const)('describes a day %s with %i workouts', (state, count, text) => {
    expect(weekDayLabelText(tuesday, 2, count, state)).toBe(text);
  });
});

describe('calendar counts', () => {
  it('counts the workouts of the month', () => {
    expect(monthCountText(0)).toBe('0 treinos');
    expect(monthCountText(1)).toBe('1 treino');
    expect(monthCountText(4)).toBe('4 treinos');
  });

  it('writes the progress of the week only when there is a goal', () => {
    expect(goalCountText(null, 2)).toBe('');
    expect(goalCountText(3, 0)).toBe('0 de 3');
  });

  it('writes the streak of weeks', () => {
    expect(streakText(0)).toBe('Sem sequência de semanas');
    expect(streakText(1)).toBe('Sequência de 1 semana');
    expect(streakText(5)).toBe('Sequência de 5 semanas');
  });

  it('writes what is left of the week, nothing without a goal', () => {
    expect(remainingText(null)).toBe('');
    expect(remainingText(0)).toBe('Meta da semana concluída');
    expect(remainingText(1)).toBe('Falta 1 nesta semana');
    expect(remainingText(2)).toBe('Faltam 2 nesta semana');
  });

  it('writes the weekly goal', () => {
    expect(goalNoteText(null)).toBe('Sem meta semanal');
    expect(goalNoteText(1)).toBe('Meta semanal: 1 treino');
    expect(goalNoteText(3)).toBe('Meta semanal: 3 treinos');
  });
});
