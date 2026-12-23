import { Tour } from '../../../shared/ui/tour/tour-step';

/** The home of the training with its card of the day settled; the value says which card it is. */
const HOME = 'app-today-home[data-day]';

/**
 * The tour of the training home. Each anchor only matches where its sentence is true: the week needs a day with a workout
 * on it, the routine and its start exist only on a day with one, and without any routine there is a single step, about
 * building it. A workout already open, here or on another device, has no tour.
 */
export const TRAINING_TOUR: Tour = {
  id: 'training',
  ready: HOME,
  steps: [
    {
      id: 'week',
      anchor: `${HOME}:not([data-day='empty']) app-week-calendar .week:has(.day:is(.planned, .done))`,
      title: $localize`:@@training.tour.week.title:Sua semana`,
      text: $localize`:@@training.tour.week.text:Cada dia mostra o treino marcado. Toque em um dia para ver.`,
      art: 'tap',
    },
    {
      id: 'today',
      anchor: `${HOME}[data-day='routine'] .routine`,
      title: $localize`:@@training.tour.today.title:O treino de hoje`,
      text: $localize`:@@training.tour.today.text:Os exercícios do dia, na ordem.`,
    },
    {
      id: 'start',
      anchor: `${HOME}[data-day='routine'] .primary.go:not([disabled])`,
      title: $localize`:@@training.tour.start.title:Começar`,
      text: $localize`:@@training.tour.start.text:Toque para iniciar e marcar cada série.`,
      art: 'tap',
    },
    {
      id: 'tabs',
      anchor: `body:has(${HOME}:not([data-day='empty'])) app-tab-bar nav:has([href='/treino/exercicios']):has([href='/treino/progresso'])`,
      title: $localize`:@@training.tour.tabs.title:Exercícios e progresso`,
      text: $localize`:@@training.tour.tabs.text:Veja como fazer cada exercício e como você evolui.`,
      art: 'tap',
    },
    {
      id: 'empty',
      anchor: `${HOME}[data-day='empty'] .routine:has(#empty-title)`,
      title: $localize`:@@training.tour.empty.title:Monte sua rotina`,
      text: $localize`:@@training.tour.empty.text:Escolha os dias e os treinos. Leva um minuto.`,
      art: 'tap',
    },
  ],
};
