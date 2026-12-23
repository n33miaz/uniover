import { Tour } from '../../../shared/ui/tour/tour-step';

/** The entry of the module with its list open: while it opens, or when it cannot, there is nothing to explain. */
const HUB = 'app-shopping-hub-page .screen:has(.paths)';

/**
 * The tour of the entry of the shopping: its four ways in, in the order of the screen. The sentences are true with a list,
 * a purchase or a history of any size, the empty ones included, and for whoever takes part in the group, not only its owner.
 */
export const SHOPPING_TOUR: Tour = {
  id: 'shopping',
  ready: HUB,
  steps: [
    {
      id: 'list',
      anchor: `${HUB} a.path[href$='/lista']`,
      title: $localize`:@@shopping.tour.list.title:Sua lista`,
      text: $localize`:@@shopping.tour.list.text:Toque em Lista para anotar o que falta em casa.`,
      art: 'tap',
    },
    {
      id: 'market',
      anchor: `${HUB} a.path[href$='/mercado']`,
      title: $localize`:@@shopping.tour.market.title:Mercado Agora`,
      text: $localize`:@@shopping.tour.market.text:Na loja, marque o que pegou e acompanhe o total.`,
      art: 'tap',
    },
    {
      id: 'history',
      anchor: `${HUB} a.ui-row[href$='/historico']`,
      title: $localize`:@@shopping.tour.history.title:Histórico`,
      text: $localize`:@@shopping.tour.history.text:Cada compra fechada fica guardada aqui.`,
      art: 'tap',
    },
    {
      id: 'details',
      anchor: `${HUB} a.ui-row[href$='/detalhes']`,
      title: $localize`:@@shopping.tour.details.title:Quem divide a lista`,
      text: $localize`:@@shopping.tour.details.text:Em Detalhes fica quem vê e mexe na lista.`,
      art: 'tap',
    },
  ],
};
