import { Tour } from '../../../shared/ui/tour/tour-step';

/**
 * The tour of the PC control, shown on the mouse: the pad is what it explains first. Each anchor only matches where its
 * sentence is true: the switch needs a screen that takes the touch, the third step names five keys and needs the five, and
 * only some PCs can restart. It waits while the person types or holds a button on the PC.
 */
export const PC_TOUR: Tour = {
  id: 'pc',
  ready: '.pc[data-phase="ready"] app-pc-mouse-page:not([data-typing]) .pad:not(.holding)',
  steps: [
    {
      id: 'pad',
      anchor: 'app-pc-mouse-page .pad',
      title: $localize`:@@pc.tour.pad.title:A tela é o mouse`,
      text: $localize`:@@pc.tour.pad.text:Arraste para mover. Um toque clica, dois dedos rolam.`,
      art: 'drag',
    },
    {
      id: 'switch',
      anchor: 'app-pc-page nav.seg[data-touch]',
      title: $localize`:@@pc.tour.switch.title:Mouse ou Tela`,
      text: $localize`:@@pc.tour.switch.text:Em Tela você vê o PC e toca direto nele.`,
      art: 'tap',
    },
    {
      id: 'keys',
      anchor:
        'app-pc-bottom-keys .keys:has([data-key="keyboard"]):has([data-key="arrows"]):has([data-key="shortcuts"]):has([data-key="media"]):has([data-key="clipboard"])',
      title: $localize`:@@pc.tour.keys.title:Teclado, setas, atalhos, mídia e transferência`,
      text: $localize`:@@pc.tour.keys.text:Abrem por cima, sem sair daqui.`,
      art: 'tap',
    },
    {
      id: 'power',
      anchor: 'app-pc-page button.power[data-restart]:enabled',
      title: $localize`:@@pc.tour.power.title:Energia do PC`,
      text: $localize`:@@pc.tour.power.text:Desligue ou reinicie o PC daqui.`,
      art: 'tap',
    },
  ],
};
