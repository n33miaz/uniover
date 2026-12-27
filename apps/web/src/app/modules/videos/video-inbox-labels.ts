import type { VideoTriage } from './video-inbox.model';

export function savedMessage(item: { triage?: VideoTriage['triage'] }): string {
  return item.triage === 'trash'
    ? $localize`:@@videos.inbox.feedback.discarded:Este link já foi descartado antes. Veja os descartados no filtro.`
    : $localize`:@@videos.inbox.feedback.saved:Link salvo com sucesso!`;
}

export function noLinkMessage(): string {
  return $localize`:@@videos.inbox.feedback.invalid:Nenhum link válido encontrado no texto informado.`;
}

export function itemsCountLabel(count: number): string {
  return $localize`:@@videos.inbox.items-count:${count} itens na caixa`;
}

export function activeFiltersLabel(count: number): string {
  return $localize`:@@videos.inbox.filters.active:Em uso: ${count}:count:`;
}

export function moreAriaLabel(url: string): string {
  return $localize`:@@videos.inbox.action.more-aria:Mais opções de ${url}:url:`;
}

export function decisionAriaLabel(url: string): string {
  return $localize`:@@videos.inbox.triage.decision-aria:Decisão do item ${url}:url:`;
}

export function useAriaLabel(use: string, url: string): string {
  return $localize`:@@videos.inbox.triage.use-aria:${use}:use: de ${url}:url:`;
}

export function clipsAriaLabel(url: string): string {
  return $localize`:@@videos.inbox.triage.clips-aria:Trechos em segundos de ${url}:url:`;
}

export function copyAriaLabel(url: string): string {
  return $localize`:@@videos.inbox.action.copy-aria:Copiar link de ${url}`;
}

export function capturedDateLabel(iso: string, locale: string): string {
  try {
    const d = new Date(iso);
    return (
      d.toLocaleDateString(locale, {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      }) +
      ' ' +
      d.toLocaleTimeString(locale, {
        hour: '2-digit',
        minute: '2-digit',
      })
    );
  } catch {
    return iso;
  }
}
