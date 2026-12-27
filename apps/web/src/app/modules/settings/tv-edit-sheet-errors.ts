import { ApiProblem, isStepUpRequired } from '../../core/auth/api-problem';

/** O que a folha estava fazendo quando deu erro: cada passo tem as suas recusas. */
export type Step = 'create' | 'update' | 'members' | 'delete' | 'merge';

/**
 * O texto de cada recusa. O 403 de passkey vem primeiro: se a confirmação foi cancelada, o interceptador devolve o 403
 * original, e é dele que a pessoa precisa saber ("nada mudou").
 */
export function errorText(problem: ApiProblem | null, step: Step): string {
  if (problem && isStepUpRequired(problem)) {
    return $localize`:@@settings.system.tv.sheet.error.unconfirmed:A mudança não foi confirmada com a passkey. Nada foi alterado.`;
  }
  // O 409 de "ajuste não suportado" tem tipo próprio: não é o 409 de "computador já em uso".
  if (problem?.kind === 'tv-light-settings-unsupported') {
    return $localize`:@@settings.system.tv.sheet.error.unsupported:Não Suportado Nesta TV.`;
  }
  if (problem?.kind === 'tv-merge-refused') {
    return $localize`:@@settings.system.tv.sheet.error.merge-refused:Essas duas TVs não podem ser a mesma.`;
  }
  switch (problem?.status) {
    case 0:
      return $localize`:@@settings.system.tv.sheet.error.network:Sem conexão. Tente de novo.`;
    case 400:
      if (
        problem.fieldErrors['restrictedBackgroundPackages'] ||
        problem.fieldErrors['focusPackages']
      ) {
        return $localize`:@@settings.system.tv.sheet.error.apps-invalid:A lista de apps tem algo inválido. Atualize a lista e escolha de novo.`;
      }
      break;
    case 404:
      return $localize`:@@settings.system.tv.sheet.error.not-found:Essa TV não existe mais. Feche e veja a lista.`;
    case 409:
      return step === 'delete'
        ? $localize`:@@settings.system.tv.sheet.error.default:A TV padrão não pode ser removida.`
        : $localize`:@@settings.system.tv.sheet.error.in-use:Esse computador já controla outra TV. Escolha outro.`;
    case 429:
      return $localize`:@@settings.system.tv.sheet.error.rate-limited:Muitas tentativas seguidas. Espere um pouco.`;
    default:
      break;
  }
  return step === 'members'
    ? $localize`:@@settings.system.tv.sheet.error.members-failed:A TV foi salva, mas as pessoas não. Salve de novo.`
    : $localize`:@@settings.system.tv.sheet.error.failed:Não foi possível salvar agora. Tente de novo.`;
}
