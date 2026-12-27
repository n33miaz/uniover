import { TRIAGE_DECISIONS, type TriageDecision, platformLabel } from './video-inbox.model';
import type { TriageFilters } from './video-triage';

export function decisionLabel(decision: TriageDecision): string {
  switch (decision) {
    case 'pending':
      return $localize`:@@videos.inbox.triage.pending:Pendente`;
    case 'transcribe':
      return $localize`:@@videos.inbox.triage.transcribe:Transcrever`;
    case 'keep':
      return $localize`:@@videos.inbox.triage.keep:Manter sem transcrição`;
    case 'trash':
      return $localize`:@@videos.inbox.triage.trash:Descartar`;
  }
}

export function useOptions() {
  return {
    video: $localize`Vídeo`,
    text: $localize`Texto`,
  };
}

export function filterMenus() {
  return [
    {
      key: 'decision',
      label: $localize`Filtrar por decisão`,
      options: {
        active: $localize`Fora da lixeira`,
        ...Object.fromEntries(
          TRIAGE_DECISIONS.map((decision) => [decision, decisionLabel(decision)]),
        ),
      },
    },
    {
      key: 'platform',
      label: $localize`Filtrar por plataforma`,
      options: {
        all: $localize`Todas as redes`,
        ...Object.fromEntries(
          (['instagram', 'youtube', 'tiktok', 'twitter', 'other'] as const).map((platform) => [
            platform,
            platformLabel(platform),
          ]),
        ),
      },
    },
    {
      key: 'use',
      label: $localize`Filtrar por uso`,
      options: {
        all: $localize`Todos os usos`,
        video: $localize`Usar vídeo`,
        text: $localize`Usar texto`,
      },
    },
    {
      key: 'sort',
      label: $localize`Ordenar links`,
      options: {
        date: $localize`Mais recentes`,
        author: $localize`Autor`,
        duration: $localize`Menor duração`,
      },
    },
  ].map(({ key, label, options }) => ({
    key: key as keyof TriageFilters,
    label,
    options: Object.entries(options),
  }));
}
