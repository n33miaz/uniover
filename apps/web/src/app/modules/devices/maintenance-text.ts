import { isStepUpRequired, problemOf } from '../../core/auth/api-problem';
import type { MaintenanceAction } from './devices-api';

/**
 * Os textos da manutenção remota e da remoção de acesso na tela de Dispositivos: rótulos, perguntas de confirmação,
 * avisos de resultado e tradução de recusa da API em frase. Funções puras: recebem o que a tela já sabe (o nome do
 * aparelho, a ação pedida, o erro), para se testarem sem componente.
 */

/** Qualquer aparelho que a tela já nomina; só o nome entra nas frases. */
interface NamedAgent {
  readonly name: string;
}

/** Agente de uma versão que não sabe fazer o pedido: ele se atualiza sozinho em algumas horas. */
export const outdatedText = () =>
  $localize`:@@devices.outdated:Este computador usa uma versão antiga do programa, sem essa função. Atualize o programa ou espere: ele se atualiza sozinho em algumas horas.`;

export function viewLogLabel(agent: NamedAgent): string {
  return $localize`:@@devices.view-log-label:Ver registro de ${agent.name}:name:`;
}

export function updateLabel(agent: NamedAgent): string {
  return $localize`:@@devices.update-label:Atualizar agora: ${agent.name}:name:`;
}

export function restartLabel(agent: NamedAgent): string {
  return $localize`:@@devices.restart-label:Reiniciar o programa de ${agent.name}:name:`;
}

export function rollbackLabel(agent: NamedAgent): string {
  return $localize`:@@devices.rollback-label:Voltar para a versão anterior de ${agent.name}:name:`;
}

export function revokeLabel(agent: NamedAgent): string {
  return $localize`:@@devices.revoke-label:Tirar o acesso de ${agent.name}:name:`;
}

export function revokeQuestion(agent: NamedAgent): string {
  return $localize`:@@devices.revoke-question:Tirar o acesso de ${agent.name}:name:? Ele para de receber comandos na hora.`;
}

export function maintenanceQuestion(agent: NamedAgent, action: MaintenanceAction): string {
  if (action === 'rollback') {
    return $localize`:@@devices.rollback-question:Voltar o programa de ${agent.name}:name: para a versão anterior? A versão de agora não será usada de novo e ele reinicia sozinho em até 15 segundos.`;
  }
  return action === 'update'
    ? $localize`:@@devices.update-question:Atualizar o programa de ${agent.name}:name: agora? Se houver versão nova, ele reinicia sozinho em até 15 segundos.`
    : $localize`:@@devices.restart-question:Reiniciar o programa de ${agent.name}:name:? Ele sai do ar por alguns segundos e volta sozinho.`;
}

/** O que a tela diz logo depois de enviar o pedido, enquanto o agente não obedece. */
export function maintenanceSentText(action: MaintenanceAction): string {
  switch (action) {
    case 'update':
      return $localize`:@@devices.update-sent:Pedido de atualização enviado. Se houver versão nova, o programa reinicia sozinho em até 15 segundos.`;
    case 'rollback':
      return $localize`:@@devices.rollback-sent:Pedido enviado. O programa volta para a versão anterior e reinicia sozinho em até 15 segundos.`;
    default:
      return $localize`:@@devices.restart-sent:Pedido de reinício enviado. O programa volta sozinho em alguns segundos.`;
  }
}

/** A recusa do pedido de atualizar, reiniciar ou voltar, em frase; o erro desconhecido recebe o texto neutro. */
export function maintenanceErrorText(error: unknown): string {
  const problem = problemOf(error);
  if (problem && isStepUpRequired(problem)) {
    return $localize`:@@devices.maintenance.unconfirmed:A ação não foi confirmada com a passkey. Nada foi feito.`;
  }
  if (problem?.isNetwork) {
    return $localize`:@@devices.network:Sem conexão. Tente de novo.`;
  }
  switch (problem?.kind) {
    case 'agent-outdated':
      return outdatedText();
    case 'no-previous-version':
      return $localize`:@@devices.maintenance.no-previous:Este computador não guardou uma versão anterior para voltar.`;
    case 'agent-offline':
      return $localize`:@@devices.maintenance.offline:O computador está desconectado. Ligue o PC e tente de novo.`;
    case 'agent-timeout':
      return $localize`:@@devices.maintenance.timeout:O computador não respondeu a tempo. Tente de novo.`;
    default:
      return problem?.status === 429
        ? $localize`:@@devices.maintenance.rate-limited:Muitos pedidos seguidos. Espere um pouco e tente de novo.`
        : $localize`:@@devices.maintenance.failed:Não foi possível fazer isso agora. Tente de novo.`;
  }
}

/** A recusa de tirar o acesso: sem rede é a rede; o resto não ganha detalhe. */
export function revokeErrorText(error: unknown): string {
  return problemOf(error)?.isNetwork
    ? $localize`:@@devices.network:Sem conexão. Tente de novo.`
    : $localize`:@@devices.revoke-failed:Não foi possível tirar o acesso agora. Tente de novo.`;
}
