import { Tour } from '../../../shared/ui/tour/tour-step';

/**
 * The tour of the TV control. Each anchor only matches where its sentence is true: the name switches TVs only with more than
 * one, the stage has three ways only with its three pages on, and the last row needs a shortcut that opens with one tap now
 * (this account may, the PC is on and the TV asks for no permission).
 */
export const TV_TOUR: Tour = {
  id: 'tv',
  ready: '.tv[data-screen-ready="tv"]',
  steps: [
    {
      id: 'name',
      anchor: 'button.title.switcher',
      title: $localize`:@@tv.tour.name.title:Sua TV`,
      text: $localize`:@@tv.tour.name.text:Toque no nome para trocar de TV.`,
      art: 'tap',
    },
    {
      id: 'pages',
      anchor: 'app-tv-control .pager[data-pages="3"]',
      title: $localize`:@@tv.tour.pages.title:Três jeitos de controlar`,
      text: $localize`:@@tv.tour.pages.text:Deslize para o lado: setas, números ou toque.`,
      art: 'swipe',
    },
    {
      id: 'keys',
      anchor: 'app-tv-bottom-keys .bottom:not(.no-channel):has(.keyboard)',
      title: $localize`:@@tv.tour.keys.title:Sempre à mão`,
      text: $localize`:@@tv.tour.keys.text:Volume, canal e teclado ficam aqui embaixo.`,
      art: 'press',
    },
    {
      id: 'shortcuts',
      anchor:
        '.tv:not(.pc-off) .shortcuts:has(button.shortcut:not(.add, .suggestion, .needs-permission, [aria-disabled]))',
      title: $localize`:@@tv.tour.shortcuts.title:Seus atalhos`,
      text: $localize`:@@tv.tour.shortcuts.text:Abra um app da TV com um toque.`,
      art: 'tap',
    },
  ],
};
