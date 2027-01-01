import { Tour } from '../../../shared/ui/tour/tour-step';

const PAGE = 'app-vacuum-page .vacuum:not(.free)';

/**
 * The tour of the vacuum. Each anchor only matches where its sentence is true: the name switches robots only with more than
 * one, the ring needs a robot that tells its battery, the keys need the two of them, and the last step a row that can be
 * changed. It waits for the reading, for a robot that answers and for a notice to leave.
 */
export const VACUUM_TOUR: Tour = {
  id: 'vacuum',
  ready: `${PAGE} .remote:not(.wait):not(:has(.notice))`,
  steps: [
    {
      id: 'name',
      anchor: `${PAGE} button.title.switcher`,
      title: $localize`:@@vacuum.tour.name.title:Seu robô`,
      text: $localize`:@@vacuum.tour.name.text:Toque no nome para trocar de robô.`,
      art: 'tap',
    },
    {
      // Nothing to touch here, so no gesture is drawn.
      id: 'state',
      anchor: `${PAGE} .ring:has(.battery)`,
      title: $localize`:@@vacuum.tour.state.title:Como ele está`,
      text: $localize`:@@vacuum.tour.state.text:O anel mostra o que o robô faz e a bateria.`,
    },
    {
      id: 'keys',
      anchor: `${PAGE} .keys:has(.key + .key)`,
      title: $localize`:@@vacuum.tour.keys.title:Limpar e voltar`,
      text: $localize`:@@vacuum.tour.keys.text:Comece ou pause a limpeza, ou mande o robô para a base.`,
      art: 'tap',
    },
    {
      id: 'adjust',
      anchor: `${PAGE} app-vacuum-rows.air:has(button.ui-row, label.ui-row)`,
      title: $localize`:@@vacuum.tour.adjust.title:Do seu jeito`,
      text: $localize`:@@vacuum.tour.adjust.text:Toque em uma linha para ajustar a limpeza.`,
      art: 'tap',
    },
  ],
};
