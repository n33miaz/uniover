import { Tour } from '../../../shared/ui/tour/tour-step';

const PAGE = 'app-climate-page .climate:not(.free)';

/**
 * The tour of the air. Each anchor only matches where its sentence is true: the name switches units only with more than one,
 * the ring turns only in a mode with degrees that the unit takes, and the modes need a second one to change to. A unit that
 * is off keeps its ring and its modes on the screen, so those two say that it has to be on. It waits for the reading, for a
 * unit that answers and for a notice to leave.
 */
export const CLIMATE_TOUR: Tour = {
  id: 'climate',
  ready: `${PAGE} .remote:not(.wait, .blank):not(:has(.notice))`,
  steps: [
    {
      id: 'name',
      anchor: `${PAGE} button.title.switcher`,
      title: $localize`:@@climate.tour.name.title:Seu ar`,
      text: $localize`:@@climate.tour.name.text:Toque no nome para trocar de ar.`,
      art: 'tap',
    },
    {
      id: 'degrees',
      anchor: `${PAGE} .ring.off:has(.knob), ${PAGE} .ring:has(.hit):not(:has(.why))`,
      title: $localize`:@@climate.tour.degrees.title:Temperatura`,
      text: $localize`:@@climate.tour.degrees.text:Com o ar ligado, gire o anel para mudar os graus.`,
      art: 'drag',
    },
    {
      id: 'modes',
      anchor: `${PAGE} .modes:has(.key + .key)`,
      title: $localize`:@@climate.tour.modes.title:Modo`,
      text: $localize`:@@climate.tour.modes.text:Com o ar ligado, toque em um modo para trocar.`,
      art: 'tap',
    },
    {
      id: 'power',
      anchor: `${PAGE} .head button.power:enabled`,
      title: $localize`:@@climate.tour.power.title:Ligar e desligar`,
      text: $localize`:@@climate.tour.power.text:O botão de energia do ar fica aqui em cima.`,
      art: 'tap',
    },
  ],
};
