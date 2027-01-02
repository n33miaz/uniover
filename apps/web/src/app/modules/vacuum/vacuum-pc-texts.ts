import type { VacuumPc, VacuumPcList, VacuumPcTask } from './vacuum-pc-access';

const OFF = $localize`:@@vacuum.pc.off:O PC está desligado.`;
const DAY = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'long' });

/** What to do about each refusal, in one sentence. */
const REFUSALS: Readonly<Record<string, string>> = {
  agent_offline: OFF,
  agent_outdated: $localize`:@@vacuum.pc.outdated:Atualize o UniOver no PC.`,
  agent_starting: $localize`:@@vacuum.pc.starting:O UniOver do PC está iniciando. Tente de novo em instantes.`,
  agent_stalled: $localize`:@@vacuum.pc.stalled:O PC está lento e não respondeu. Tente de novo.`,
  agent_timeout: $localize`:@@vacuum.pc.timeout:O PC não respondeu a tempo. Tente de novo.`,
  uncertain: $localize`:@@vacuum.pc.uncertain:O PC não confirmou se guardou a chave. Entregue de novo.`,
  busy: $localize`:@@vacuum.pc.busy:O PC está com outro pedido. Feche a janela do código nele ou espere 5 minutos.`,
  expired: $localize`:@@vacuum.pc.expired:O código venceu. Entregue de novo para ver outro.`,
  no_screen: $localize`:@@vacuum.pc.no-screen:Desbloqueie o PC para ver o código na tela dele.`,
  sealed_invalid: $localize`:@@vacuum.pc.sealed:O PC não conseguiu abrir a chave. Entregue de novo.`,
  unreachable: $localize`:@@vacuum.pc.unreachable:O robô não respondeu ao PC. Veja se ele está ligado, na mesma rede do PC.`,
  not_paired: $localize`:@@vacuum.pc.not-paired:O robô não aceitou a chave. Conecte-o de novo neste celular.`,
  not_known: $localize`:@@vacuum.pc.not-known:O PC ainda não funciona com este modelo de robô.`,
  invalid: $localize`:@@vacuum.pc.invalid:O PC não aceitou. Ele guarda a chave de até 8 robôs.`,
  full: $localize`:@@vacuum.pc.full:Sua conta já tem o máximo de robôs.`,
  forbidden: $localize`:@@vacuum.pc.forbidden:Sua conta não pode entregar a chave de um robô.`,
  unknown_robot: $localize`:@@vacuum.pc.gone:O robô ou o PC saiu da sua conta.`,
  unknown_unit: $localize`:@@vacuum.pc.unknown:O robô não está mais neste celular.`,
  rate_limited: $localize`:@@vacuum.pc.rate:Foram muitos pedidos seguidos. Espere um minuto e tente de novo.`,
  no_server: $localize`:@@vacuum.pc.no-server:Sem resposta do UniOver. Veja a internet e tente de novo.`,
  cancelled: $localize`:@@vacuum.pc.cancelled:Você fechou a janela do código. Entregue de novo para digitar.`,
  hidden: $localize`:@@vacuum.pc.hidden:O app saiu da tela. Entregue de novo com ele aberto.`,
  code_refused: $localize`:@@vacuum.pc.code:Foram 5 códigos errados. Em 5 minutos, peça outro.`,
};
const OTHER = $localize`:@@vacuum.fail.other:Não deu certo. Tente de novo.`;

export const pcRefusalText = (code: string) => REFUSALS[code] ?? OTHER;

export const PC_STEPS: Readonly<Record<VacuumPcTask['step'], string>> = {
  asking: $localize`:@@vacuum.pc.asking:Pedindo o código ao PC…`,
  typing: $localize`:@@vacuum.pc.typing:Digite o código que aparece no PC.`,
  sending: $localize`:@@vacuum.pc.sending:Enviando a chave ao PC…`,
  taking: $localize`:@@vacuum.pc.taking:Tirando a chave do PC…`,
};

/** What the PC has of the robot; empty when there is nothing to say. */
export function pcStateText({ state, since, connected }: VacuumPc): string {
  if (state === 'ready') {
    const day = since ? DAY.format(new Date(since)) : '--';
    return $localize`:@@vacuum.pc.since:Com a chave desde ${day}:day:`;
  }
  if (state === 'key_changed')
    return $localize`:@@vacuum.pc.changed:A chave mudou. Entregue de novo.`;
  if (state === 'removing')
    return connected
      ? $localize`:@@vacuum.pc.erasing:Apagando a chave…`
      : $localize`:@@vacuum.pc.removing:Será apagada quando o PC ligar.`;
  return connected ? '' : OFF;
}

/** What the sheet says above the PCs: why one cannot get the key here, or what the key is for. */
export function pcLeadText({ give, forbidden, pcs }: VacuumPcList): string {
  if (give === 'update')
    return $localize`:@@vacuum.pc.update:Atualize o app neste celular para entregar a chave.`;
  if (give === 'phone')
    return $localize`:@@vacuum.pc.phone:Para entregar a chave, abra uma vez o app no celular que conectou o robô.`;
  if (forbidden) return $localize`:@@vacuum.pc.control:Sua conta não tem o controle do PC.`;
  return pcs.length === 0
    ? $localize`:@@vacuum.pc.none:Conecte um PC à sua conta em Computadores.`
    : $localize`:@@vacuum.pc.lead:Com a chave, o PC controla o robô mesmo com você fora de casa.`;
}
