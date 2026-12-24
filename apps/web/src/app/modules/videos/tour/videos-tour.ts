import { Tour } from '../../../shared/ui/tour/tour-step';

const INBOX = 'app-video-inbox-page .inbox-container';
const EMPTY = `${INBOX}:has(.empty-title)`;

/**
 * The tour of the video links. An empty box explains how links get in; one with links, what to do with them. It waits while
 * the links are read or imported, while the person writes, and for the question and the notice about a shared link.
 */
export const VIDEOS_TOUR: Tour = {
  id: 'videos',
  ready: `${INBOX}:not(:has(.loading-state, .notice, .share-confirm, .import-btn--busy, input:focus, textarea:focus))`,
  steps: [
    {
      id: 'add',
      anchor: `${INBOX} .add-form:has(input:enabled)`,
      title: $localize`:@@videos.tour.add.title:Cole um link`,
      text: $localize`:@@videos.tour.add.text:Cole o link do vídeo e toque em Salvar.`,
      art: 'tap',
    },
    {
      id: 'import',
      anchor: `${EMPTY} .import-btn`,
      title: $localize`:@@videos.tour.import.title:Traga do Instagram`,
      text: $localize`:@@videos.tour.import.text:Importe a sua exportação e os links entram de uma vez.`,
      art: 'tap',
    },
    {
      id: 'share',
      anchor: `${EMPTY} .empty-state`,
      title: $localize`:@@videos.tour.share.title:Salve de outros apps`,
      text: $localize`:@@videos.tour.share.text:No Android, compartilhe um link com o UniOver e ele aparece aqui.`,
      art: 'tap',
    },
    {
      id: 'find',
      anchor: `${INBOX} .list-section > .triage-controls`,
      title: $localize`:@@videos.tour.find.title:Ache de novo`,
      text: $localize`:@@videos.tour.find.text:Busque por legenda, autor ou código, ou use os filtros.`,
      art: 'tap',
    },
    {
      id: 'open',
      anchor: `${INBOX} .item-card .item-actions:has(.btn-open):has(.btn-copy)`,
      title: $localize`:@@videos.tour.open.title:Seu link guardado`,
      text: $localize`:@@videos.tour.open.text:Abra o vídeo ou copie o link com um toque.`,
      art: 'tap',
    },
    {
      id: 'decide',
      anchor: `${INBOX} .item-card > .triage-controls > select`,
      title: $localize`:@@videos.tour.decide.title:Decida o destino`,
      text: $localize`:@@videos.tour.decide.text:Escolha transcrever, manter ou descartar cada link.`,
      art: 'tap',
    },
  ],
};
