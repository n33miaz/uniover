import type { TvPhase } from '../../../shared/ui/status-phase';
import { silentTvFix } from './tv-hidden';
import { type TvStatus, tvOffText } from './tv-store-status';
import type { TvLinkState, TvState } from './tv-types';

/**
 * Texto curto de cada estado do controle. `hibernating` é "controle dormindo": quem dorme é a sessão com a TV, a TV
 * segue como está, então nunca se diz "TV desligada". Sem agente, o que está desligado é o agente (e não a TV).
 */
export function statusLabel(status: TvStatus): string {
  switch (status) {
    case 'not-paired':
      return $localize`:@@tv.status.not-paired:TV não pareada`;
    case 'hot':
      return $localize`:@@tv.status.hot:conectada`;
    case 'hibernating':
      return $localize`:@@tv.status.hibernating:controle dormindo`;
    case 'tv-waking':
      return $localize`:@@tv.status.waking:TV ligando…`;
    case 'agent-off':
      return $localize`:@@tv.status.agent-off:computador desligado`;
    case 'unconfigured':
      return $localize`:@@tv.status.unconfigured:sem computador configurado`;
    case 'offline':
      return $localize`:@@tv.status.offline:sem rede`;
    case 'pc-off':
      return $localize`:@@tv.status.pc-off:PC desligado`;
    case 'tv-off':
      return linkLabel('tv_off');
    case 'unresponsive':
      return $localize`:@@tv.status.unresponsive:sem resposta`;
    case 'tv-unreachable':
      return $localize`:@@tv.status.tv-unreachable:PC não alcança a TV`;
    case 'permission-needed':
      return $localize`:@@tv.status.permission-needed:falta a permissão na TV`;
    case 'app-unpaired':
      return $localize`:@@tv.status.app-unpaired:celular não pareado`;
    case 'app-only':
      return $localize`:@@tv.status.app-only:só pelo app Android`;
    default:
      return $localize`:@@tv.status.loading:reconectando…`;
  }
}

/**
 * O texto da faixa fina do alto do controle; `null` nos estados que não a usam (os demais avisos têm a linha do motivo).
 */
export function stripText(status: TvStatus, seenAt: string | null): string | null {
  switch (status) {
    case 'pc-off':
      return $localize`:@@tv.strip.pc-off:PC desligado`;
    case 'offline':
      return seenAt
        ? $localize`:@@tv.strip.offline-seen:Sem rede. Visto às ${seenAt}:time:`
        : $localize`:@@tv.strip.offline:Sem rede`;
    case 'tv-waking':
      return $localize`:@@tv.strip.waking:TV ligando`;
    default:
      return null;
  }
}

/** What the power button is waiting for. */
export function powerWaitText(expected: 'on' | 'off'): string {
  return expected === 'on'
    ? $localize`:@@tv.power.label-turning-on:Ligando a TV`
    : $localize`:@@tv.power.label-turning-off:Desligando a TV`;
}

/** What the button that turns the TV on does. */
export function turnOnText(): string {
  return $localize`:@@tv.apps-why.fix-wake:Ligar a TV`;
}

/** The name of a TV that did not confirm that it turned on, on the notice line and in the panel of the status. */
export function unconfirmedLabel(): string {
  return $localize`:@@tv.status.unconfirmed:Sem Confirmação`;
}

/** What is known of a TV that answers and did not say that it turned on: nobody calls it on, nor off. */
export function unconfirmedText(): string {
  return $localize`:@@tv.reason.unconfirmed:A TV respondeu, mas não disse se está ligada. Os botões funcionam.`;
}

/**
 * The TV in use is off, in standby or silent, so the way ahead is to turn it on. The Sleep Mode is a TV that is on. Whether
 * a request has a way out is for `TvStore.canTurnOn` to say.
 */
export function wantsTurnOn(
  status: TvStatus,
  link: TvLinkState | null,
  power: TvState['power'] | undefined,
): boolean {
  switch (status) {
    case 'tv-off':
    case 'tv-unreachable':
    case 'unresponsive':
      return true;
    case 'hot':
      return link === 'tv_standby' && power === 'off';
    default:
      return false;
  }
}

/** A frase do elo entre a tela, o PC e a TV; sem um valor que se conheça, diz que não há confirmação. */
export function linkLabel(state: TvLinkState | null): string {
  switch (state) {
    case 'pc_offline':
      return $localize`:@@tv.link.pc-offline:PC desligado ou sem conexão`;
    case 'tv_off':
      return $localize`:@@tv.link.tv-off:TV desligada`;
    case 'tv_standby':
      return $localize`:@@tv.link.tv-standby:TV em standby`;
    case 'tv_sleep':
      return $localize`:@@tv.link.tv-sleep:TV no Modo Dormir`;
    case 'tv_unresponsive':
      return $localize`:@@tv.link.tv-unresponsive:A TV não responde ao PC`;
    case 'ready':
      return $localize`:@@tv.link.ready:Tudo pronto`;
    default:
      return $localize`:@@tv.link.unconfirmed:Estado da TV sem confirmação`;
  }
}

/**
 * O que o indicador do cabeçalho conta, com mais detalhe do que o `TvStatus` do store:
 * - `connected` · `sleeping` · `connecting` (ainda sem certeza, inclusive com o servidor acordando: sai verde) ·
 *   `waking` (a TV está ligando: o agente abre a sessão e ela ainda não respondeu; não é erro) ·
 *   `agent-off` · `pc-off` (o computador do agente, confirmado desligado) · `unresponsive` (a leitura passou do prazo
 *   sem resposta) · `offline` (o aparelho está sem rede);
 * - `tv-off`: a TV está desligada (ou não responde ao celular que a controla);
 * - `unconfirmed`: the TV answers, but it did not say that the request to turn it on worked;
 * - `permission-needed`: o PC achou a TV, mas ninguém escolheu "Permitir" na tela dela;
 * - `not-configured` e `repair-failed` são os casos de **atenção**: pedem uma providência de quem cuida da casa.
 *   O store não tem uma fase de erro própria, então ela é derivada destes dois fatos concretos: nenhum agente foi
 *   configurado, ou o último aviso do vigia diz que o reparo do controle falhou.
 */
export type TvIndicator =
  | 'connected'
  | 'sleeping'
  | 'connecting'
  | 'waking'
  | 'unresponsive'
  | 'tv-off'
  | 'unconfirmed'
  | 'tv-unreachable'
  | 'permission-needed'
  | 'agent-off'
  | 'pc-off'
  | 'not-configured'
  | 'not-paired'
  | 'offline'
  | 'repair-failed';

export type { TvPhase };

/** Aviso do vigia que marca atenção: o reparo automático do controle não deu certo. */
export const WATCHDOG_REPAIR_FAILED = 'repair_failed';

/**
 * Mapeia o estado do store (e o último aviso do vigia, se houver) para o indicador. A falha de reparo só pesa
 * enquanto o controle parece de pé (conectado ou dormindo): com o agente fora do ar ou sem rede, o problema que
 * interessa a quem olha já é outro.
 */
export function deriveIndicator(status: TvStatus, watchdogKind: string | null): TvIndicator {
  switch (status) {
    case 'offline':
      return 'offline';
    case 'unresponsive':
      return 'unresponsive';
    case 'tv-off':
      return 'tv-off';
    case 'tv-unreachable':
      return 'tv-unreachable';
    case 'permission-needed':
      return 'permission-needed';
    case 'pc-off':
      return 'pc-off';
    case 'unconfigured':
      return 'not-configured';
    case 'not-paired':
    case 'app-unpaired':
    case 'app-only':
      return 'not-paired';
    case 'agent-off':
      return 'agent-off';
    case 'tv-waking':
      return 'waking';
    case 'hibernating':
      return watchdogKind === WATCHDOG_REPAIR_FAILED ? 'repair-failed' : 'sleeping';
    case 'hot':
      return watchdogKind === WATCHDOG_REPAIR_FAILED ? 'repair-failed' : 'connected';
    default:
      return 'connecting';
  }
}

export function indicatorPhase(indicator: TvIndicator): TvPhase {
  switch (indicator) {
    case 'connected':
      return 'connected';
    case 'sleeping':
      return 'sleeping';
    case 'connecting':
    case 'waking':
      return 'connecting';
    case 'unresponsive':
    case 'tv-off':
    case 'unconfirmed':
    case 'tv-unreachable':
      return 'no-reply';
    case 'agent-off':
      return 'agent-off';
    case 'pc-off':
      return 'pc-off';
    case 'offline':
      return 'offline';
    default:
      return 'attention';
  }
}

/**
 * Ação do painelzinho: `wake` acorda o controle; `retry` lê o estado de novo e tenta acordar; `permission` abre a folha
 * que faz a TV mostrar o pedido.
 */
export type TvIndicatorAction = 'wake' | 'retry' | 'permission';

/** Um problema conhecido, em um título curto e uma frase do que fazer. */
export interface TvIndicatorHint {
  readonly title: string;
  readonly body: string;
}

export interface TvIndicatorText {
  readonly title: string;
  readonly meaning: string;
  readonly action: TvIndicatorAction | null;
  readonly actionLabel: string;
  /** Causas conhecidas e o que fazer; vazio quando o estado não tem o que listar. */
  readonly hints: readonly TvIndicatorHint[];
}

const NO_ACTION = '';
const NO_HINTS: readonly TvIndicatorHint[] = [];

/**
 * Os três jeitos de o serviço do controle remoto da própria TV (o Android TV Remote Service, que o agente usa) falhar
 * sem culpa do UniOver. Quando o reparo automático desiste, é por um deles que se começa a procurar.
 */
export function remoteServiceHints(): readonly TvIndicatorHint[] {
  return [
    {
      title: $localize`:@@tv.indicator.hint.outdated.title:Serviço Desatualizado`,
      body: $localize`:@@tv.indicator.hint.outdated.body:Atualize o Android TV Remote Service na TV e reinicie a TV depois.`,
    },
    {
      title: $localize`:@@tv.indicator.hint.stopped.title:Serviços Parados`,
      body: $localize`:@@tv.indicator.hint.stopped.body:Se os serviços da TV não iniciaram direito, reinicie a TV.`,
    },
    {
      title: $localize`:@@tv.indicator.hint.box.title:Caixa de TV`,
      body: $localize`:@@tv.indicator.hint.box.body:Algumas caixas desligam todos os serviços ao desligar. Ligue a caixa e espere o sistema abrir.`,
    },
  ];
}

/** Por que o PC não alcança a TV, do mais comum ao mais raro, e o que fazer em cada caso. */
export function tvUnreachableHints(): readonly TvIndicatorHint[] {
  return [
    {
      title: $localize`:@@tv.indicator.hint.tv-off.title:A TV Está Ligada?`,
      body: $localize`:@@tv.indicator.hint.tv-off.body:Ligue a TV pelo controle dela; o UniOver volta sozinho quando ela responder.`,
    },
    {
      title: $localize`:@@tv.indicator.hint.network.title:Outra Rede`,
      body: $localize`:@@tv.indicator.hint.network.body:A TV precisa estar no cabo ou no Wi-Fi de uma rede do PC. O PC procura nas redes todas.`,
    },
    {
      title: $localize`:@@tv.indicator.hint.router.title:Roteador Desligado`,
      body: $localize`:@@tv.indicator.hint.router.body:Ligue o roteador de novo, mesmo sem internet. Sem ele, o PC não chega à TV.`,
    },
    {
      // A TV pode ter entrado sozinha noutra rede salva nela (o ponto de acesso do celular), onde o PC não está: o passo
      // físico é trazê-la de volta pela própria TV, ou religar o roteador.
      title: $localize`:@@tv.indicator.hint.left.title:A TV Saiu da Rede`,
      body: $localize`:@@tv.indicator.hint.left.body:Na TV, abra Configurações > Rede e escolha a rede em que o PC está.`,
    },
  ];
}

/**
 * Nome do estado em linguagem simples, uma frase do que ele significa e a ação possível (se houver). Para quem não pode
 * controlar a TV (`canControl` falso) as frases só contam o estado: nada manda tocar, acordar ou usar botões, que essa
 * pessoa não tem.
 */
export function indicatorText(
  indicator: TvIndicator,
  hibernateMinutes: number,
  canControl = true,
  agentOffText: string | null = null,
  canTurnOn = true,
  unanswered = false,
): TvIndicatorText {
  const retry = $localize`:@@tv.indicator.retry:Tentar de Novo`;
  switch (indicator) {
    case 'connected':
      return {
        title: $localize`:@@tv.indicator.connected.title:Conectada`,
        meaning: canControl
          ? $localize`:@@tv.indicator.connected.meaning:O controle está falando com a TV. Depois de ${hibernateMinutes}:minutes: min sem uso ele dorme sozinho e acorda no primeiro toque.`
          : $localize`:@@tv.indicator.connected.meaning-view:O controle está falando com a TV. Depois de ${hibernateMinutes}:minutes: min sem uso ele dorme sozinho.`,
        action: null,
        actionLabel: NO_ACTION,
        hints: NO_HINTS,
      };
    case 'sleeping':
      return {
        title: $localize`:@@tv.indicator.sleeping.title:Dormindo`,
        meaning: canControl
          ? $localize`:@@tv.indicator.sleeping.meaning:Só o controle está dormindo para poupar a TV; ela continua como estava. O primeiro toque acorda.`
          : $localize`:@@tv.indicator.sleeping.meaning-view:Só o controle está dormindo para poupar a TV; ela continua como estava.`,
        action: 'wake',
        actionLabel: $localize`:@@tv.indicator.wake:Acordar o controle`,
        hints: NO_HINTS,
      };
    case 'connecting':
      return {
        title: $localize`:@@tv.indicator.connecting.title:Reconectando…`,
        meaning: canControl
          ? $localize`:@@tv.indicator.connecting.meaning:Buscando o estado da TV. Os botões já funcionam e esperam a conexão voltar.`
          : $localize`:@@tv.indicator.connecting.meaning-view:Buscando o estado da TV.`,
        action: null,
        actionLabel: NO_ACTION,
        hints: NO_HINTS,
      };
    case 'waking':
      return {
        title: $localize`:@@tv.indicator.waking.title:TV ligando…`,
        meaning: canControl
          ? $localize`:@@tv.indicator.waking.meaning:A TV está ligando e ainda não respondeu. O toque espera a TV responder, sem precisar repetir.`
          : $localize`:@@tv.indicator.waking.meaning-view:A TV está ligando e ainda não respondeu.`,
        action: null,
        actionLabel: NO_ACTION,
        hints: NO_HINTS,
      };
    case 'unresponsive':
      return {
        title: $localize`:@@tv.indicator.unresponsive.title:Sem Resposta`,
        meaning: $localize`:@@tv.indicator.unresponsive.meaning:O controle não recebeu resposta a tempo. Tente de novo.`,
        action: 'retry',
        actionLabel: retry,
        hints: NO_HINTS,
      };
    case 'tv-off':
      return {
        title: unanswered
          ? $localize`:@@tv.indicator.unresponsive.title:Sem Resposta`
          : linkLabel('tv_off'),
        meaning: unanswered ? silentTvFix() : tvOffText(),
        action: canControl && canTurnOn ? 'wake' : 'retry',
        actionLabel: canControl && canTurnOn ? turnOnText() : retry,
        hints: NO_HINTS,
      };
    case 'unconfirmed':
      return {
        title: unconfirmedLabel(),
        meaning: unconfirmedText(),
        action: canControl && canTurnOn ? 'wake' : 'retry',
        actionLabel: canControl && canTurnOn ? turnOnText() : retry,
        hints: NO_HINTS,
      };
    case 'tv-unreachable':
      return {
        title: $localize`:@@tv.indicator.tv-unreachable.title:O PC não alcança a TV`,
        meaning: canControl
          ? $localize`:@@tv.indicator.tv-unreachable.meaning:O computador está ligado, mas não consegue falar com a TV. Ele procura a TV sozinho; tocar abaixo pede a procura agora.`
          : $localize`:@@tv.indicator.tv-unreachable.meaning-view:O computador está ligado, mas não consegue falar com a TV. Ele procura a TV sozinho.`,
        action: 'retry',
        actionLabel: $localize`:@@tv.indicator.tv-unreachable.action:Procurar a TV`,
        hints: tvUnreachableHints(),
      };
    case 'permission-needed':
      return {
        title: $localize`:@@tv.indicator.permission-needed.title:Falta a Permissão da TV`,
        meaning: canControl
          ? $localize`:@@tv.indicator.permission-needed.meaning:O computador achou a TV, mas ela ainda não aceitou o UniOver. Peça agora e escolha Permitir na tela da TV.`
          : $localize`:@@tv.indicator.permission-needed.meaning-view:O computador achou a TV, mas ela ainda não aceitou o UniOver.`,
        action: 'permission',
        actionLabel: $localize`:@@tv.permission.ask:Pedir Agora`,
        hints: NO_HINTS,
      };
    case 'pc-off':
      return {
        title: agentOffText ?? $localize`:@@tv.indicator.pc-off.title:PC Desligado`,
        meaning: $localize`:@@tv.indicator.pc-off.meaning:O computador que fala com a TV está desligado. Ligue-o e o controle volta.`,
        action: 'retry',
        actionLabel: retry,
        hints: NO_HINTS,
      };
    case 'agent-off':
      return {
        title: $localize`:@@tv.indicator.agent-off.title:Computador desligado`,
        meaning: $localize`:@@tv.indicator.agent-off.meaning:O computador que fala com a TV não está conectado. Ligue-o e o controle volta.`,
        action: 'retry',
        actionLabel: retry,
        hints: NO_HINTS,
      };
    case 'not-configured':
      return {
        title: $localize`:@@tv.indicator.not-configured.title:Sem computador configurado`,
        meaning: $localize`:@@tv.indicator.not-configured.meaning:Nenhum computador foi configurado para controlar a TV. Conecte um em Dispositivos para usar o controle.`,
        action: 'retry',
        actionLabel: retry,
        hints: NO_HINTS,
      };
    case 'not-paired':
      return {
        title: $localize`:@@tv.indicator.not-paired.title:TV não pareada`,
        meaning: $localize`:@@tv.indicator.not-paired.meaning:Sem pareamento válido com esta TV. Pareie para usar o controle.`,
        action: null,
        actionLabel: NO_ACTION,
        hints: NO_HINTS,
      };
    case 'offline':
      return {
        title: $localize`:@@tv.indicator.offline.title:Sem rede`,
        meaning: $localize`:@@tv.indicator.offline.meaning:Este aparelho está sem internet. O controle volta sozinho quando a conexão voltar.`,
        action: null,
        actionLabel: NO_ACTION,
        hints: NO_HINTS,
      };
    default:
      return {
        title: $localize`:@@tv.indicator.repair-failed.title:Atenção`,
        meaning: canControl
          ? $localize`:@@tv.indicator.repair-failed.meaning:O reparo automático do controle não deu certo. Os botões podem não funcionar.`
          : $localize`:@@tv.indicator.repair-failed.meaning-view:O reparo automático do controle não deu certo.`,
        action: 'retry',
        actionLabel: retry,
        hints: remoteServiceHints(),
      };
  }
}
