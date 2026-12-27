import type { TrainingDayState } from '../domain/progress/training-rhythm';
import { type CalendarDay, type CalendarMonth, dateAt } from './week-calendar-model';

/** Textos do calendário da semana e do mês: só recebem valores prontos, sem ler o banco nem a tela. */

/** A semana começa no domingo. */
export const weekdays = [
  $localize`:@@training.today.calendar.sun:dom`,
  $localize`:@@training.today.calendar.mon:seg`,
  $localize`:@@training.today.calendar.tue:ter`,
  $localize`:@@training.today.calendar.wed:qua`,
  $localize`:@@training.today.calendar.thu:qui`,
  $localize`:@@training.today.calendar.fri:sex`,
  $localize`:@@training.today.calendar.sat:sáb`,
];

const fullDate = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'full', timeZone: 'UTC' });
const monthName = new Intl.DateTimeFormat('pt-BR', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

const sentenceCase = (value: string) => value.charAt(0).toLocaleUpperCase('pt-BR') + value.slice(1);

export function monthNameText(month: CalendarMonth): string {
  return sentenceCase(monthName.format(new Date(Date.UTC(month.year, month.month - 1, 1))));
}

export function fullDateText(key: string): string {
  return sentenceCase(fullDate.format(new Date(`${key}T00:00:00Z`)));
}

export function monthCountText(count: number): string {
  return count === 1
    ? $localize`:@@training.today.calendar.month-one:1 treino`
    : $localize`:@@training.today.calendar.month-many:${count}:count: treinos`;
}

/** "1 de 3": treinos feitos e a meta da semana; vazio sem meta (o rodapé avisa que ela não foi definida). */
export function goalCountText(goal: number | null, count: number): string {
  return goal === null
    ? ''
    : $localize`:@@training.today.calendar.goal-progress:${count}:count: de ${goal}:goal:`;
}

export function streakText(weeks: number): string {
  return weeks === 0
    ? $localize`:@@training.today.calendar.streak-none:Sem sequência de semanas`
    : weeks === 1
      ? $localize`:@@training.today.calendar.streak-one:Sequência de 1 semana`
      : $localize`:@@training.today.calendar.streak:Sequência de ${weeks}:weeks: semanas`;
}

export function remainingText(remaining: number | null): string {
  if (remaining === null) return '';
  return remaining === 0
    ? $localize`:@@training.today.calendar.goal-complete:Meta da semana concluída`
    : remaining === 1
      ? $localize`:@@training.today.calendar.goal-remaining-one:Falta 1 nesta semana`
      : $localize`:@@training.today.calendar.goal-remaining:Faltam ${remaining}:remaining: nesta semana`;
}

export function goalNoteText(goal: number | null): string {
  return goal === null
    ? $localize`:@@training.today.calendar.goal-none:Sem meta semanal`
    : goal === 1
      ? $localize`:@@training.today.calendar.goal-note-one:Meta semanal: 1 treino`
      : $localize`:@@training.today.calendar.goal-note:Meta semanal: ${goal}:goal: treinos`;
}

export function dayLabelText(day: CalendarDay, done: boolean): string {
  const date = fullDate.format(dateAt(day));
  return done
    ? $localize`:@@training.today.calendar.day-done:${date}:date:, treino feito`
    : $localize`:@@training.today.calendar.day-empty:${date}:date:, sem treino`;
}

export function weekDayLabelText(
  day: CalendarDay,
  index: number,
  count: number,
  state: TrainingDayState,
): string {
  const visibleDate = `${weekdays[index]} ${day.day}`;
  if (state === 'absent')
    return $localize`:@@training.today.calendar.week-day-absent:${visibleDate}:date:, ausência planejada`;
  if (state === 'planned')
    return $localize`:@@training.today.calendar.week-day-planned:${visibleDate}:date:, treino planejado`;
  if (state === 'rest')
    return $localize`:@@training.today.calendar.week-day-rest:${visibleDate}:date:, descanso`;
  return count === 0
    ? $localize`:@@training.today.calendar.week-day-empty:${visibleDate}:date:, sem treino`
    : count === 1
      ? $localize`:@@training.today.calendar.week-day-one:${visibleDate}:date:, 1 treino`
      : $localize`:@@training.today.calendar.week-day-many:${visibleDate}:date:, ${count}:count: treinos`;
}
