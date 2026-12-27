import { problemOf } from '../../core/auth/api-problem';

/** O texto de cada recusa ao criar um convite. */
export function createError(error: unknown): string {
  const problem = problemOf(error);
  if (problem?.kind === 'too-many-invites') {
    return $localize`:@@settings.guests.too-many:Há convites pendentes demais. Remova um antes de criar outro.`;
  }
  if (problem?.kind === 'invite-tv-unavailable') {
    return $localize`:@@settings.guests.tv-unavailable:O convite não foi criado: uma das TVs escolhidas não pode ser compartilhada. Confira a lista e tente de novo.`;
  }
  if (problem?.kind === 'invite-tvs-need-module') {
    return $localize`:@@settings.guests.tvs-need-module:O convite não foi criado: para compartilhar uma TV, ligue "Ver a TV" no que a pessoa poderá fazer.`;
  }
  if (problem?.kind === 'permission-not-held') {
    return $localize`:@@settings.guests.not-held:O convite não foi criado: você só pode liberar o que a sua conta também tem.`;
  }
  if (problem?.status === 403) {
    return $localize`:@@settings.guests.unconfirmed:O convite não foi criado: falta a confirmação com a passkey. Cadastre uma passkey em Segurança e tente de novo.`;
  }
  if (problem?.status === 400) {
    return $localize`:@@settings.guests.invalid:O convite não foi criado: confira o nome e o que a pessoa poderá fazer.`;
  }
  if (problem?.status === 429) {
    return $localize`:@@settings.guests.rate-limited:Muitas tentativas seguidas. Espere um pouco.`;
  }
  if (problem?.isNetwork) {
    return $localize`:@@settings.guests.network:Sem conexão. Tente de novo.`;
  }
  return $localize`:@@settings.guests.create-failed:Não foi possível criar o convite agora.`;
}
