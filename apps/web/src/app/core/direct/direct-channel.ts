import { HttpErrorResponse } from '@angular/common/http';
import {
  DestroyRef,
  Injectable,
  InjectionToken,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { Subject, firstValueFrom } from 'rxjs';
import { problemOf } from '../auth/api-problem';
import { DEVICE_KEYS } from '../auth/device-keys';
import { PcAvailability, type PcStatus } from '../modules/pc-availability';
import { registerUnsavedWork } from '../pwa/unsaved-work';
import { SessionState } from '../session/session-state';
import { ClientTelemetry } from '../telemetry/client-telemetry';
import { DirectUsage } from './direct-usage';
import { PcChoice } from './pc-choice';
import { PcHttp } from './pc-http';
import { namesPeer, withPeerProof } from './peer-proof';

/** A capacidade que o agente do PC declara quando oferece o canal direto (WebRTC). */
export const PC_RTC_CAPABILITY = 'pc.rtc.v1';
/** A capacidade que o agente declara quando o canal também leva as teclas e o texto da TV (escopo `tv` da oferta). */
export const TV_RTC_CAPABILITY = 'tv.rtc.v1';

/** Esperas (ms) entre as tentativas de abrir o canal depois de uma falha; a última se repete. */
export const DIRECT_BACKOFF_MS: readonly number[] = [5_000, 15_000, 60_000];
/**
 * A primeira reabertura depois de o canal ter PARADO (`stalled`) é bem mais curta que o recuo de uma falha: um solavanco
 * de Wi-Fi não deve deixar a pessoa na nuvem lenta por 5 s. Só vale quando não houve outra reabertura assim há menos de
 * {@link STABLE_MS} (um canal que para toda hora volta ao recuo de sempre, e cresce).
 */
export const STALLED_FIRST_RETRY_MS = 1_500;
/** Quanto a coleta de candidatos pode levar antes de a oferta sair com o que já há. */
export const GATHER_TIMEOUT_MS = 2_000;
/** Prazo para os dois canais abrirem e o agente aceitar o token (o agente fecha em 15 s). */
export const OPEN_TIMEOUT_MS = 12_000;
/** De quanto em quanto tempo o sinal de vida vai ao agente (e dá o RTT). */
export const PING_MS = 1_000;
/**
 * Sem resposta do sinal de vida por tanto tempo, o canal é SUSPEITO de parado. Wi-Fi com economia de energia dorme por
 * 2 a 3 s sem perder o canal: só a SEGUNDA amostra seguida acima disto (o próximo sinal de vida) o derruba e a nuvem
 * assume (ver {@link STALL_CONFIRMATIONS}).
 */
export const STALL_MS = 4_500;
/** Quantas verificações seguidas do sinal de vida acima de {@link STALL_MS} dão o canal por parado. */
export const STALL_CONFIRMATIONS = 2;
/** O comando que não recebe a resposta do agente no canal: resultado incerto (a mesma regra da nuvem). */
export const ACK_TIMEOUT_MS = 6_500;
/**
 * Intervalo mínimo entre duas mensagens de movimento no canal direto (a nuvem usa 32 ms): ele não cobra por pedido e o dedo
 * gera 60 a 120 eventos por segundo. O agente aceita 240 por segundo.
 */
export const DIRECT_POINTER_INTERVAL_MS = 10;
/** Reenvio do último total do ponteiro depois de uma pausa: cobre a mensagem perdida sem retransmissão. */
export const POINTER_TAIL_MS = 60;
/** Quanto antes do fim da vida do canal o app abre outro (a vida vem do agente, no `ready`). */
export const RENEW_MARGIN_MS = 30_000;
/** O canal que durou isto (ou mais) antes de cair já provou que funciona: o recuo recomeça do início. */
export const STABLE_MS = 60_000;
/** How long a hidden page keeps an open PC channel (the screen session it carries has the same grace); a page that goes away closes it at once. */
export const DIRECT_HIDDEN_GRACE_MS = 30_000;
/** Wait before another renewal after one that failed with the channel in use still alive. */
export const RENEW_RETRY_MS = 5_000;
/** How long the new channel may take to serve once the one in use ended: past it, this is a drop like any other. */
export const RENEW_SWAP_LIMIT_MS = 8_000;
/**
 * Quanto o par fica aberto depois do `bye` (o aviso do motivo ao agente): fechar a conexão na mesma hora costuma levar a
 * mensagem junto, e o agente ficaria sem saber por que o canal caiu.
 */
export const BYE_FLUSH_MS = 100;
/** Prazo para o agente firmar a escala de relógio (dois sinais de vida): sem ela, nenhum comando é aceito. */
export const CLOCK_TIMEOUT_MS = 4_000;
/** Teto da espera de silêncio da nuvem antes de o canal assumir (um pedido lento da nuvem não pode adiar o canal sem fim). */
export const MAX_CLOUD_IDLE_MS = 2_000;
/** Acima disto no buffer do canal do ponteiro, a mensagem é pulada (a próxima traz a soma). */
const MAX_BUFFERED_BYTES = 16_384;

/**
 * O que o canal pode levar, como a API o concede na oferta: `pc` (ponteiro, cliques, teclas, texto e mídia do PC) e `tv` (as
 * teclas e o texto da TV que o agente controla). É um canal do APARELHO: o PC e a TV usam o mesmo, cada um com o seu escopo.
 */
export type DirectScope = 'pc' | 'tv' | 'screen';

/** Quem pediu o canal aberto: a tela do PC e a da TV. Ele fica aberto enquanto houver alguém que o queira. */
export type DirectOwner = 'pc' | 'tv';

/** As mensagens da TV no canal: o `tv.key.v3` (todas as teclas; o agente que tem o canal as entende) e o texto. */
export type TvDirectCommandType = 'tv.key.v3' | 'tv.text.v1';

/** A TV que a tela quer controlar pelo canal e se ela pode agora (agente conectado, com o canal da TV, e permissão de controlar). */
export interface DirectTvTarget {
  /** A TV escolhida; `null` quando a conta só tem uma (a API usa a única visível). */
  readonly tvId: string | null;
  /** O agente dela declarou `pc.rtc.v1` e `tv.rtc.v1`, está conectado, e a pessoa pode controlar a TV: o canal pode abrir. */
  readonly usable: boolean;
  /**
   * A sessão com a TV está aberta agora (`hot`): só então o canal leva as teclas. Com a TV dormindo ou acordando o agente reabre a
   * sessão antes de responder (a nuvem espera mais por isso que o prazo do canal), então a nuvem leva.
   */
  readonly live: boolean;
}

/** Os comandos que o canal de entrada leva: os mesmos tipos `pc.*` da nuvem, só os de entrada, e os da TV. */
export type DirectCommandType =
  | TvDirectCommandType
  | 'pc.click.v1'
  | 'pc.click.v2'
  | 'pc.key.v1'
  | 'pc.key.v2'
  | 'pc.text.v1'
  | 'pc.text.v2'
  | 'pc.text.v3'
  | 'pc.media.v1'
  | 'pc.pointer.zoom.v1'
  | 'pc.tap.v1'
  | 'pc.volume.v1';

/**
 * As mensagens v2 que só um agente que as lista no `ready` entende no canal (`caps`). Um agente anterior não manda o campo:
 * mandar a mensagem mesmo assim seria recusada (e contada como violação), e o clique ou o texto se perderia.
 */
const CHANNEL_LISTED_TYPES: ReadonlySet<DirectCommandType> = new Set<DirectCommandType>([
  'pc.click.v2',
  'pc.text.v2',
  'pc.text.v3',
  'pc.pointer.zoom.v1',
  'pc.tap.v1',
  'pc.volume.v1',
  // As da TV só existem num canal que a API concedeu com o escopo `tv`: o `ready` as lista, e só então valem.
  'tv.key.v3',
  'tv.text.v1',
]);

/**
 * Acima disto de ida e volta medida no canal, a TV volta para a nuvem: um canal que demora mais que o piso da nuvem (200 a
 * 460 ms medidos) não ajuda, e a nuvem não custa nada. O sinal de vida mede a cada segundo.
 */
export const DIRECT_TV_MAX_RTT_MS = 250;

/** O ponto tocado na imagem da tela: o monitor, a posição relativa nele e o tamanho dele que o app viu. */
export interface DirectAbsoluteTarget {
  readonly m: number;
  /** A impressão do arranjo dos monitores do `s.mon` que o app usou: o PC recusa a posição num arranjo que mudou. */
  readonly l: number;
  readonly u: number;
  readonly v: number;
  readonly w: number;
  readonly h: number;
}

const MAX_ABS_SEQ = 2_147_483_647;

/** O comando nem saiu (o canal não está aberto agora): quem chama segue pela nuvem, sem risco de repetir. */
export class DirectNotSent extends Error {}

/** O agente recusou a tecla da TV antes de entregá-la (fila cheia ou limite). A nuvem pode repetir sem duplicar. */
export class DirectRetryCloud extends Error {}

/** A resposta do `POST /pc/rtc/offer`. */
export interface DirectAnswer {
  readonly sessionId: string;
  readonly sdp: string;
  readonly token: string;
  /** O que a API concedeu ao canal; uma API de antes não diz, e então é só o PC. */
  readonly scopes: readonly DirectScope[];
  /** O PC da própria pessoa em que o canal abriu; ausente num canal só da TV ou com uma API de antes. */
  readonly agentId?: string;
}

/** O que a oferta pede: os escopos e, com o da TV, qual TV (sem ela a API usa a única que a conta vê). */
export interface DirectOfferRequest {
  readonly parentSessionId?: string;
  readonly scopes: readonly DirectScope[];
  readonly tvId: string | null;
}

/**
 * A fábrica do `RTCPeerConnection`: `null` onde o navegador não tem WebRTC (o WebKit dos testes, um app antigo). Sem
 * servidor de terceiros (`iceServers` vazio): nenhum STUN de ninguém, nenhum IP público na oferta.
 */
export const PC_RTC_FACTORY = new InjectionToken<(() => RTCPeerConnection) | null>(
  'PC_RTC_FACTORY',
  {
    providedIn: 'root',
    factory: () =>
      typeof RTCPeerConnection === 'undefined'
        ? null
        : () => new RTCPeerConnection({ iceServers: [] }),
  },
);

/** A sinalização do canal direto: a oferta e o fechamento passam pela API autenticada. */
@Injectable({ providedIn: 'root' })
export class DirectSignaling {
  private readonly http = inject(PcHttp);
  private readonly deviceKeys = inject(DEVICE_KEYS);

  async offer(
    localSdp: string,
    request: DirectOfferRequest = { scopes: ['pc'], tvId: null },
  ): Promise<DirectAnswer> {
    const sdp = namesPeer(localSdp) ? await withPeerProof(localSdp, this.deviceKeys) : localSdp;
    // O pedido só do PC sai como sempre saiu (uma API anterior ao escopo o aceita); com a TV, leva os escopos e a TV.
    const payload: Record<string, unknown> =
      request.scopes.length === 1 && request.scopes[0] === 'pc'
        ? { sdp }
        : {
            sdp,
            scopes: [...request.scopes],
            ...(request.tvId !== null ? { tvId: request.tvId } : {}),
            ...(request.parentSessionId ? { parentSessionId: request.parentSessionId } : {}),
          };
    const namesPc = request.scopes.includes('pc') || request.scopes.includes('screen');
    const body = await firstValueFrom(this.http.offer<unknown>(payload, namesPc));
    const dto = body as Record<string, unknown> | null;
    if (
      !dto ||
      typeof dto['sessionId'] !== 'string' ||
      typeof dto['sdp'] !== 'string' ||
      typeof dto['token'] !== 'string'
    ) {
      throw new Error('resposta de oferta fora do formato');
    }
    const granted = Array.isArray(dto['scopes'])
      ? dto['scopes'].filter(
          (scope): scope is DirectScope => scope === 'pc' || scope === 'tv' || scope === 'screen',
        )
      : ['pc' as const];
    return {
      sessionId: dto['sessionId'],
      sdp: dto['sdp'],
      token: dto['token'],
      scopes: granted,
      ...(typeof dto['agentId'] === 'string' ? { agentId: dto['agentId'] } : {}),
    };
  }

  async close(sessionId: string, keepalive = false): Promise<void> {
    await firstValueFrom(this.http.session(sessionId, 'close', null, keepalive));
  }
}

/** Espera a coleta de candidatos terminar (ou o prazo curto): a oferta sai inteira, sem depender de trickle. */
export function gatherDirectIce(connection: RTCPeerConnection): Promise<void> {
  if (connection.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, GATHER_TIMEOUT_MS);
    function done() {
      clearTimeout(timer);
      connection.removeEventListener('icegatheringstatechange', check);
      resolve();
    }
    function check() {
      if (connection.iceGatheringState === 'complete') done();
    }
    connection.addEventListener('icegatheringstatechange', check);
  });
}

interface Pending {
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  /**
   * Uma recusa de antes da entrega (`busy`, `rate_limited`) pode ser repetida pela nuvem sem duplicar a ação. Só a TV: as teclas dela
   * não têm o código de operação que a nuvem usa para não repetir. No PC a mesma recusa segue como o 429 de sempre: repetir um
   * comando de entrada pela nuvem fecharia o canal.
   */
  readonly retryByCloud: boolean;
}

interface Link {
  readonly connection: RTCPeerConnection;
  readonly pointer: RTCDataChannel;
  readonly input: RTCDataChannel;
  sessionId: string | null;
  /** O que este canal pediu na oferta: quem passa a querer algo que ele não pediu o refaz (o que a API recusou não se repete). */
  readonly requested: ReadonlySet<DirectScope>;
  /** A TV que este canal pediu (`null`: a única que a conta vê). Trocar de TV refaz o canal: o agente é o da TV. */
  readonly tvId: string | null;
  /** O PC da pessoa em que o canal abriu, como a oferta respondeu (`null`: só a TV, ou uma API de antes). */
  agentId: string | null;
  /** O estado do PC que a tela tinha quando a oferta respondeu: é mais velho que ela, então não diz que o PC mudou. */
  statusAtAnswer: PcStatus | null;
  /** O `auth` já saiu no canal de entrada: o agente tem um canal a que o `bye` se refere (e nunca o recebe como primeira mensagem). */
  authSent: boolean;
  /** The v2 messages the agent listed in the `ready` of this channel, and the life it gave (seconds). */
  types: ReadonlySet<string>;
  life: number;
  /** Rejects when this side lets the link go, so the opening does not wait for its deadlines. */
  readonly dropped: Promise<never>;
  readonly drop: () => void;
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A época de uma página: 64 bits aleatórios em 16 hexadecimais (o agente e a API validam esse formato). */
export function newCloudEpoch(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** O 409 `pc-direct-revoked`: a pessoa perdeu o acesso enquanto o canal abria. */
function isDirectRevoked(error: unknown): boolean {
  if (!(error instanceof HttpErrorResponse) || error.status !== 409) return false;
  const type = (error.error as { type?: unknown } | null)?.type;
  return typeof type === 'string' && type.endsWith('/pc-direct-revoked');
}

/**
 * Por que a API recusou a última oferta do canal do PC, quando o `type` estável diz: sem a permissão (`forbidden`) ou
 * aparelho ainda não permitido pelo dono na tela do PC (`device-*`). Qualquer outra falha mantém `null`.
 */
export type DirectOfferRefusal =
  'forbidden' | 'device-pending' | 'device-denied' | 'device-unknown';

export function offerRefusalOf(error: unknown): DirectOfferRefusal | null {
  const problem = problemOf(error);
  if (problem?.status !== 403) return null;
  switch (problem.kind) {
    case 'pc-direct-forbidden':
      return 'forbidden';
    case 'pc-device-pending':
      return 'device-pending';
    case 'pc-device-denied':
      return 'device-denied';
    case 'pc-device-unknown':
      return 'device-unknown';
    default:
      return null;
  }
}

/** Em que passo da abertura do canal a falha aconteceu. */
export type DirectOpenStage =
  | 'setup'
  | 'local-offer'
  | 'offer'
  | 'remote-answer'
  | 'channels'
  | 'auth-send'
  | 'ready'
  | 'clock';

/**
 * Por que o canal direto não abriu. Lista fechada (vai para a telemetria: nunca leva mensagem de erro, oferta, resposta nem
 * token). Os nomes que já existem na tela do PC (`ScreenFailureCause`) são os mesmos.
 */
export type DirectOpenCause =
  | DirectOfferRefusal
  | 'offer-network'
  | 'offer-session'
  | 'offer-unavailable'
  | 'offer-failed'
  | 'access-lost'
  | 'setup'
  | 'local-offer'
  | 'remote-answer'
  | 'auth-send'
  | 'connection-failed'
  | 'open-timeout'
  | 'start-timeout'
  | 'clock-timeout';

/** A causa de uma falha de abertura, pelo erro e pelo passo em que ele aconteceu. */
export function directOpenCauseOf(error: unknown, stage: DirectOpenStage): DirectOpenCause {
  switch (stage) {
    case 'setup':
    case 'local-offer':
    case 'remote-answer':
    case 'auth-send':
      return stage;
    case 'channels':
      return 'open-timeout';
    case 'ready':
      return 'start-timeout';
    case 'clock':
      return 'clock-timeout';
    case 'offer': {
      if (isDirectRevoked(error)) return 'access-lost';
      const refusal = offerRefusalOf(error);
      if (refusal) return refusal;
      const problem = problemOf(error);
      if (problem === null) return 'offer-failed';
      if (problem.isNetwork) return 'offer-network';
      if (problem.status === 401) return 'offer-session';
      return problem.status >= 500 ? 'offer-unavailable' : 'offer-failed';
    }
  }
}

/** Um erro que a tela já sabe traduzir (`pcFailureOf`): o canal fala a língua das respostas da API. */
function failureFor(code: string | undefined): HttpErrorResponse {
  switch (code) {
    case 'rate_limited':
      return new HttpErrorResponse({ status: 429 });
    case 'invalid_message':
    case 'not_allowed':
      return new HttpErrorResponse({ status: 400 });
    case 'expired':
    case 'not_ready':
      return new HttpErrorResponse({ status: 504 });
    default:
      return new HttpErrorResponse({ status: 502, error: { agentError: code ?? 'failed' } });
  }
}

/**
 * O canal direto (WebRTC) entre o app e o computador: um acelerador OPCIONAL, do APARELHO (não só do PC). Um canal só leva o PC
 * (`pc`), a TV (`tv`) ou os dois, conforme o que a API concedeu na oferta; as telas do PC e da TV o dividem (`start`/`stop` por
 * dono) e cada uma só usa o que o seu escopo cobre. Fica em `core/` porque os dois módulos o usam e um módulo nunca importa de outro.
 *
 * O PC: A nuvem continua sendo o caminho de sempre e a
 * reserva automática: qualquer falha ao abrir, qualquer queda ou parada do canal devolve tudo a ela, sem aviso e sem
 * que a tela perceba além do ponto de estado.
 *
 * - **Quando tenta:** com a tela do PC aberta e visível, o PC conectado e declarando `pc.rtc.v1`, e o navegador tendo
 *   WebRTC. Falhou, tenta de novo com recuo (5, 15, 60 s). Escondeu a página, fecha (o agente solta o que o PC segurava).
 * - **Quando usa:** só com o canal aberto E nenhum pedido da nuvem ainda em voo (ver {@link trackCloud}): o que já saiu
 *   pela nuvem termina antes de o seguinte sair pelo canal, então nada passa na frente de nada na troca. Na volta (o
 *   canal caiu) a nuvem assume na hora; o que estava no canal sem resposta fica como resultado incerto, nunca reenviado.
 * - **O que leva:** o ponteiro vai num canal sem ordem nem retransmissão como TOTAL acumulado com número de sequência
 *   (a mensagem perdida não perde caminho; a atrasada é ignorada pelo agente), e cliques, teclas, texto e mídia vão no
 *   canal ordenado e confiável, cada um com o total do ponteiro daquele instante (o clique nunca passa na frente do
 *   movimento que o antecedeu) e a resposta do agente. Energia e favoritos só pela nuvem (confirmação e trilha na API).
 * - **A TV:** teclas e texto (`tv.key.v3`, `tv.text.v1`) vão no canal ordenado, só com o escopo `tv`, e só quando nenhum pedido da
 *   TV está em voo pela nuvem (a nuvem responde depois de o agente executar, então terminou = executado) e a ida e volta do canal
 *   está abaixo do piso da nuvem ({@link DIRECT_TV_MAX_RTT_MS}). Quem não puder, ou o canal que cair, devolve à nuvem sem ruído.
 * - **Segurança:** a oferta e a resposta (com a impressão digital DTLS) passam pela API autenticada, e a primeira
 *   mensagem do canal leva o token de uso único que ela emitiu.
 */
@Injectable({ providedIn: 'root' })
export class DirectChannel {
  private readonly availability = inject(PcAvailability);
  private readonly session = inject(SessionState);
  private readonly choice = inject(PcChoice);
  private readonly signaling = inject(DirectSignaling);
  private readonly factory = inject(PC_RTC_FACTORY);
  private readonly usage = inject(DirectUsage);
  private readonly telemetry = inject(ClientTelemetry);

  /** Quem quer o canal aberto agora (a tela do PC, a da TV): ele só fecha de vez quando não sobra ninguém. */
  private readonly owners = new Set<DirectOwner>();
  private get wanted(): boolean {
    return this.owners.size > 0;
  }
  /** A TV que a tela da TV quer controlar pelo canal; `null` sem a tela (ou sem TV). */
  private readonly tvTarget = signal<DirectTvTarget | null>(null);
  /** Pedidos da TV em voo pela nuvem: o canal só leva a TV com a nuvem em silêncio (a ordem das teclas). */
  private readonly tvCloudInFlight = signal(0);
  private hidden = false;
  private resumedAt: number | null = null;
  /** O que a API concedeu ao canal aberto agora (vazio sem canal). */
  private readonly grantedScopes = signal<readonly DirectScope[]>([]);
  /** Outro aparelho tomou o canal, ou a sessão deixou de valer: só uma ação da pessoa (a tela abrir de novo) tenta outra vez. */
  private suspended = false;
  /**
   * A API disse que a pessoa perdeu o acesso (409 `pc-direct-revoked`, ou o agente fechou com `revoked`): nada de nova tentativa
   * com recuo. Volta com a tela abrindo de novo ou quando o token de acesso é renovado (`revokedAtExpiry` é o vencimento de
   * quando isso aconteceu: mudou, a sessão foi renovada).
   */
  private revoked = false;
  private revokedAtExpiry: number | null = null;
  /** O canal já levou o primeiro comando: daqui em diante os comandos de entrada vão só por ele (a nuvem fecha o canal em uso). */
  private adopted = false;
  private openedAt = 0;
  private renewTimer: ReturnType<typeof setTimeout> | null = null;
  private renewPending = false;
  private clockWaiter: (() => void) | null = null;
  private busyProbe: (() => boolean) | null = null;
  private connecting = false;
  private retryPending = false;
  /** A API recusou a permissão do PC (403 `forbidden`): a abertura não se repete sozinha até `retryNow`. */
  private refused = false;
  private link: Link | null = null;
  /** The channel that will replace the one in use (renewal): it only becomes `link` once it can serve. */
  private standby: Link | null = null;
  /** The channel in use ended while its replacement opens (the PC ends it when the new offer arrives). */
  private linkEnded = false;
  private swapTimer: ReturnType<typeof setTimeout> | null = null;
  /** Closes the channel when the page stays hidden longer than {@link DIRECT_HIDDEN_GRACE_MS}. */
  private hiddenTimer: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private backoffTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private tailTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPong = 0;
  /** Verificações seguidas do sinal de vida acima de `STALL_MS` (o canal só cai na segunda). */
  private stallStrikes = 0;
  /** Quando foi a última reabertura rápida depois de um canal parado (para não repeti-la em laço). */
  private lastStalledRetryAt = Number.NEGATIVE_INFINITY;
  private pingCount = 0;
  private readonly pingSentAt = new Map<number, number>();
  private lastRtt: number | null = null;
  /** As mensagens v2 que o agente deste canal listou no `ready` (vazio até ele responder, e com um agente anterior). */
  private channelTypes: ReadonlySet<string> = new Set();
  private readyWaiter: (() => void) | null = null;
  private readonly pending = new Map<string, Pending>();
  private commandCount = 0;
  private cloudInFlight = 0;
  /**
   * O último número (`seq`) dado a um pedido de clique, tecla, texto ou mídia pela nuvem (crescente na vida da página). Vai ao
   * agente como marcador (`cs`) no `auth` e em cada comando do canal: o que a nuvem entregar com número até ele é anterior à
   * troca de caminho (chegou tarde) e não fecha o canal; um número maior é pedido novo da nuvem e fecha.
   */
  private cloudSeq = 0;
  /**
   * A época desta página (sorteada quando ela abre): o contador acima recomeça do zero numa página reaberta, então o `seq`
   * sozinho não diz de qual página vem. Vai junto com o `seq` nos pedidos da nuvem e com o marcador (`ce`) no canal.
   */
  readonly cloudEpoch = newCloudEpoch();
  /** Quando o último pedido da nuvem terminou, e quanto ele levou (a "ida e volta" da nuvem, com teto). */
  private lastCloudDoneAt = 0;
  private cloudRtt = 0;
  private readonly lostListeners = new Set<() => void>();
  private cleanup: (() => void) | null = null;
  /** Fechamentos que esperam o `bye` sair (ver {@link BYE_FLUSH_MS}): a destruição do serviço os executa na hora. */
  private readonly delayedCloses = new Map<ReturnType<typeof setTimeout>, () => void>();
  private account = this.session.accountId();
  /** The close request of the last channel, so a change of PC can wait for it. */
  private closing: Promise<void> = Promise.resolve();

  /** O canal está aberto e o agente aceitou o token. */
  private readonly open = signal(false);
  /** A recusa de permissão ou de aparelho da última tentativa de abrir o canal do PC (`null` quando aceito ou em outra falha). */
  private readonly offerRefusal = signal<DirectOfferRefusal | null>(null);
  readonly pcOfferRefusal = this.offerRefusal.asReadonly();
  /** A causa da última falha de abertura do canal do PC (`null` quando abriu ou ainda não falhou). */
  private readonly openFailure = signal<DirectOpenCause | null>(null);
  readonly pcOpenFailure = this.openFailure.asReadonly();
  /** Por onde os comandos saem agora, para o ponto de estado da tela. */
  readonly mode = computed<'direct' | 'cloud'>(() => (this.open() ? 'direct' : 'cloud'));
  private readonly swapping = signal(false);
  /** The channel is being replaced by its renewal: the session id is about to change, and nothing dropped. */
  readonly renewing = this.swapping.asReadonly();
  /** O último tempo de ida e volta medido no canal (ms), ou `null`. */
  readonly rtt = signal<number | null>(null);
  /** Sessão de entrada autenticada que pode acompanhar a medição. */
  readonly pcSessionId = computed(() =>
    this.open() && this.grantedScopes().includes('pc') ? (this.link?.sessionId ?? null) : null,
  );
  private readonly pointerSamples = new Subject<{ sessionId: string; milliseconds: number }>();
  /** Uma amostra por resposta, inclusive quando o RTT é igual ao anterior. */
  readonly pointerRtt = this.pointerSamples.asObservable();

  // Os totais do ponteiro desde que o canal abriu, e o número da última mensagem.
  private seq = 0;
  /** A última posição absoluta (toque na imagem da tela do PC) enviada: cresce a cada posição e o toque leva o maior. */
  private absSeq = 0;
  private totals = { x: 0, y: 0, w: 0, h: 0 };

  constructor() {
    effect(() => {
      this.availability.status();
      this.session.accountId();
      this.session.expiresAt();
      this.choice.id();
      this.tvTarget();
      untracked(() => {
        // O token de acesso foi renovado: o acesso pode ter voltado, e a próxima avaliação tenta o canal.
        if (this.revoked && this.session.expiresAt() !== this.revokedAtExpiry) this.revoked = false;
        // Outra conta na aba: o canal era do PC da anterior.
        if (this.session.accountId() !== this.account) {
          this.account = this.session.accountId();
          this.startOver('account');
        }
        this.evaluate();
      });
    });
    const stayed = this.choice.onLeave(() => {
      this.startOver('rescope');
      return this.closing;
    });
    inject(DestroyRef).onDestroy(() => {
      stayed();
      this.destroy();
    });
    // Comando em voo ou algo segurado no PC (botão, tecla): uma recarga o cortaria no meio.
    // The PC page on show, or away for a moment, is in use too: a reload would close the channel and the screen with it.
    registerUnsavedWork(
      () => this.pending.size > 0 || this.busyProbe?.() === true || this.pcInUse(),
      'live',
    );
  }

  private pcInUse(): boolean {
    return (
      this.owners.has('pc') && (document.visibilityState !== 'hidden' || this.hiddenTimer !== null)
    );
  }

  /** The channel and everything learned from its failures belong to the previous account or PC. */
  private startOver(reason: 'account' | 'rescope'): void {
    this.suspended = false;
    this.revoked = false;
    this.takePendingRetry(this.account, this.link);
    this.refused = false;
    this.attempts = 0;
    this.lastStalledRetryAt = Number.NEGATIVE_INFINITY;
    this.clearBackoff();
    this.offerRefusal.set(null);
    this.openFailure.set(null);
    this.teardown(reason, { quiet: true });
  }

  /**
   * O canal pode levar o próximo comando de entrada agora. O primeiro só sai por ele com a nuvem sem nada em voo E em silêncio
   * há pelo menos uma ida e volta dela (a resposta da nuvem sai antes de o agente ler o pedido: sem essa folga, um movimento
   * ainda a caminho chegaria depois do primeiro comando do canal). Dali em diante é só ele: o agente fecha o canal em uso no
   * instante em que chega um comando de entrada novo pela nuvem (para um aperto atrasado do canal nunca cair depois de um
   * soltar da nuvem), então misturar os dois derrubaria o canal.
   */
  canUse(): boolean {
    // Um canal só da TV (a tela do PC abriu por cima dele e ainda não o refez) não leva o PC: o agente recusaria cada mensagem
    // como violação e fecharia o canal. A nuvem leva até o canal ser refeito com o escopo do PC.
    // O PC em uso mudou: o canal ainda é do anterior, e a nuvem já leva ao novo até ele ser refeito.
    // Durante a troca pela renovação o canal de antes já não responde: a nuvem leva até o novo servir.
    if (!this.open() || this.swapping() || !this.grantedScopes().includes('pc') || this.pcMoved()) {
      return false;
    }
    if (!this.adopted && this.cloudInFlight === 0 && this.cloudQuiet()) this.adopted = true;
    return this.adopted;
  }

  /**
   * O agente deste canal entende este comando? Os de sempre sim (todo agente com canal os tem); as mensagens v2 novas só se
   * ele as listou no `ready`. Quando não, quem chama manda pela nuvem, onde a API confere o que o agente de agora declarou.
   */
  accepts(type: DirectCommandType): boolean {
    return !CHANNEL_LISTED_TYPES.has(type) || this.channelTypes.has(type);
  }

  /**
   * O canal pode levar a TV agora: aberto, com o escopo `tv` concedido e a lista do `ready` com as mensagens da TV, sem nenhum pedido
   * da TV em voo pela nuvem (o que saiu antes pela nuvem já foi executado quando a resposta voltou) e com a ida e volta abaixo do piso
   * da nuvem. Falso é só "a nuvem leva": nada quebra.
   */
  canUseTv(): boolean {
    const target = this.tvTarget();
    if (
      !this.open() ||
      this.swapping() ||
      !this.grantedScopes().includes('tv') ||
      this.tvCloudInFlight() > 0 ||
      target?.usable !== true ||
      !target.live ||
      // O canal é da TV que ele pediu: trocar de TV o refaz, e até lá a nuvem leva.
      this.link?.tvId !== target.tvId
    ) {
      return false;
    }
    const rtt = this.rtt();
    return rtt === null || rtt <= DIRECT_TV_MAX_RTT_MS;
  }

  /** Marca um pedido da TV em voo pela nuvem até terminar: o canal só volta a levar a TV quando nenhum está no ar. */
  trackTvCloud<T>(call: Promise<T>): Promise<T> {
    this.tvCloudInFlight.update((count) => count + 1);
    const done = () => {
      this.tvCloudInFlight.update((count) => count - 1);
    };
    call.then(done, done);
    return call;
  }

  /** O que a API concedeu ao canal aberto agora (para a tela dizer por onde a TV sai). */
  readonly scopes = this.grantedScopes.asReadonly();

  /** A tela da TV diz qual TV quer controlar pelo canal e se ela pode agora; o canal abre (ou refaz) com o escopo da TV. */
  setTvTarget(target: DirectTvTarget | null): void {
    // Só a troca de TV vence o pedido de nova tentativa: sem alvo, ele ainda vale para o PC.
    if (
      target !== null &&
      this.link !== null &&
      this.link.requested.has('tv') &&
      this.link.tvId !== target.tvId
    ) {
      this.takePendingRetry(this.account, this.link);
    }
    this.tvTarget.set(target);
  }

  /** A nuvem está em silêncio há pelo menos uma ida e volta dela (nunca usada: já está). */
  private cloudQuiet(): boolean {
    return Date.now() - this.lastCloudDoneAt >= this.cloudRtt;
  }

  /** O número do próximo pedido de clique, tecla, texto ou mídia pela nuvem (um contador só, crescente). */
  nextCloudSeq(): number {
    return ++this.cloudSeq;
  }

  /**
   * Quem usa o canal diz se algo está segurado no PC (botão, modificador). A renovação do canal (a vida dele é curta) espera
   * isto acabar: trocar de canal no meio de um arrasto o soltaria.
   */
  setBusyProbe(probe: (() => boolean) | null): void {
    this.busyProbe = probe;
  }

  /**
   * Marca um pedido da nuvem em voo até terminar. O canal só passa a levar comandos quando nenhum está em voo: o que saiu
   * antes pela nuvem termina antes do que sai depois pelo canal.
   */
  trackCloud<T>(call: Promise<T>): Promise<T> {
    this.cloudInFlight++;
    const started = Date.now();
    const done = () => {
      this.cloudInFlight--;
      const now = Date.now();
      this.lastCloudDoneAt = now;
      this.cloudRtt = Math.min(MAX_CLOUD_IDLE_MS, Math.max(0, now - started));
    };
    call.then(done, done);
    return call;
  }

  /** Avisa quando o canal cai sem a tela ter pedido (a tela solta o que o PC segurava e segue pela nuvem). */
  onLost(listener: () => void): () => void {
    this.lostListeners.add(listener);
    return () => this.lostListeners.delete(listener);
  }

  /** A tela do PC (ou a da TV) abriu: passa a tentar o canal enquanto ela estiver visível. */
  start(owner: DirectOwner = 'pc'): void {
    this.suspended = false; // abrir a tela de novo é uma ação da pessoa: tenta outra vez
    this.revoked = false;
    const already = this.wanted;
    this.owners.add(owner);
    if (already) {
      this.evaluate();
      return;
    }
    this.hidden = document.visibilityState === 'hidden';
    const onPageHide = () => {
      this.clearHiddenTimer();
      this.hidden = true;
      this.resumedAt = null;
      this.teardown('hidden', { keepalive: true });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        // A short trip away keeps the PC channel, and the screen on it; with something held on the PC it closes now, to let go.
        if (this.owners.has('pc') && this.open() && this.busyProbe?.() !== true) {
          this.clearHiddenTimer();
          this.hiddenTimer = setTimeout(onPageHide, DIRECT_HIDDEN_GRACE_MS);
        } else {
          onPageHide();
        }
      } else {
        this.clearHiddenTimer();
        if (this.hidden) {
          this.hidden = false;
          this.resumedAt = performance.now();
        }
        // A pessoa voltou: tenta já, sem esperar o recuo de uma tentativa de antes de esconder.
        this.clearBackoff();
        this.evaluate();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    this.cleanup = () => {
      this.clearHiddenTimer();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
    };
    this.evaluate();
  }

  private clearHiddenTimer(): void {
    if (this.hiddenTimer !== null) clearTimeout(this.hiddenTimer);
    this.hiddenTimer = null;
  }

  /**
   * A tela do PC (ou a da TV) fechou. O canal só fecha quando não sobra ninguém que o queira (o agente solta o que o PC segurava); se
   * a outra tela segue aberta, ele fica como está, e o escopo que ela não usa mais não custa nada.
   */
  stop(owner: DirectOwner = 'pc'): void {
    this.owners.delete(owner);
    if (!this.owners.has('pc')) {
      this.takePendingRetry(this.account, this.link);
      this.refused = false;
      this.offerRefusal.set(null);
      // A recusa do PC já não segura a TV que sobrou: reavalia a demanda dela (um canal já aberto fica como está).
      this.evaluate();
    }
    if (this.wanted) return;
    this.release();
  }

  /** Ninguém mais quer o canal: solta os ouvintes da página e o recuo, e fecha o que estiver aberto. */
  private release(): void {
    this.cleanup?.();
    this.cleanup = null;
    this.resumedAt = null;
    this.clearBackoff();
    this.attempts = 0;
    this.teardown('stopped', {});
  }

  /** O app foi destruído: nenhum temporizador, ouvinte ou conexão pode sobreviver a ele. */
  private destroy(): void {
    this.owners.clear();
    this.release();
    for (const [timer, close] of this.delayedCloses) {
      clearTimeout(timer);
      close();
    }
    this.delayedCloses.clear();
  }

  /** Pede uma nova tentativa imediata (por exemplo, logo depois que este aparelho foi aprovado no PC). */
  retryNow(): void {
    if (!this.owners.has('pc') || this.suspended || this.revoked) return;
    // Se a oferta ainda está abrindo, espera saber se ela concedeu o escopo do PC.
    if (this.connecting) {
      this.retryPending = true;
      return;
    }
    this.refused = false;
    this.attempts = 0;
    this.clearBackoff();
    // Uma oferta conjunta pode ter aberto só a TV enquanto o aparelho ainda aguardava aprovação.
    if (this.open() && this.desiredScopes().has('pc') && !this.grantedScopes().includes('pc')) {
      this.teardown('rescope', {});
    }
    this.evaluate();
  }

  /** Movimento do dedo, já somado pela tela. O total acumulado cobre qualquer mensagem que se perca. */
  sendPointer(dx: number, dy: number, scrollX: number, scrollY: number): void {
    const link = this.link;
    if (!link || !this.open() || !this.grantedScopes().includes('pc')) throw new DirectNotSent();
    this.totals.x += dx;
    this.totals.y += dy;
    this.totals.w += scrollX;
    this.totals.h += scrollY;
    const heartbeat = dx === 0 && dy === 0 && scrollX === 0 && scrollY === 0;
    this.seq++;
    this.emitPointer(link, heartbeat);
    this.usage.note(link.sessionId);
    // Uma pausa depois do último movimento: o mesmo total outra vez (o agente ignora se a primeira chegou).
    if (this.tailTimer !== null) clearTimeout(this.tailTimer);
    this.tailTimer = setTimeout(() => {
      this.tailTimer = null;
      if (this.link === link && this.open()) this.emitPointer(link, false);
    }, POINTER_TAIL_MS);
  }

  /**
   * A posição do dedo sobre a imagem da tela do PC, relativa ao monitor `m` (`u` e `v` de 0 a 65535; `w` e `h` são o tamanho
   * que o app viu em `s.mon`). Vai no canal do ponteiro, sem resposta: a seguinte corrige a que se perder. Lança
   * {@link DirectNotSent} se o canal não está aberto ou o agente não declarou o toque na tela.
   */
  sendAbsolute(target: DirectAbsoluteTarget): void {
    const link = this.link;
    if (
      !link ||
      !this.open() ||
      !this.grantedScopes().includes('pc') ||
      !this.channelTypes.has('pc.pointer.abs.v1')
    ) {
      throw new DirectNotSent();
    }
    if (link.pointer.readyState !== 'open' || link.pointer.bufferedAmount > MAX_BUFFERED_BYTES) {
      return;
    }
    const next = this.absSeq + 1;
    if (next > MAX_ABS_SEQ) throw new DirectNotSent();
    try {
      link.pointer.send(JSON.stringify({ k: 'abs', s: next, ...target }));
      this.absSeq = next;
      this.usage.note(link.sessionId);
    } catch {
      // o canal fechou agora: o `close` já derruba o estado
    }
  }

  /**
   * Manda um comando no canal de entrada e espera a resposta do agente. Se o canal não está aberto, lança
   * {@link DirectNotSent} (nada saiu). Se ele cai ou o agente não responde no prazo depois de enviado, o resultado é
   * incerto: o erro tem o mesmo formato da nuvem (504) e o comando NÃO é reenviado por outro caminho.
   */
  command(type: DirectCommandType, body: Record<string, unknown>): Promise<void> {
    const link = this.link;
    if (!link || !this.open() || this.swapping() || link.input.readyState !== 'open') {
      return Promise.reject(new DirectNotSent());
    }
    // Cada mensagem só vai se o canal tem o escopo dela: o agente recusa o resto como violação, e violações demais fecham o canal.
    if (!this.grantedScopes().includes(type.startsWith('tv.') ? 'tv' : 'pc')) {
      return Promise.reject(new DirectNotSent());
    }
    const id = `c${++this.commandCount}`;
    const message: Record<string, unknown> = {
      k: 'cmd',
      i: id,
      t: type,
      b: body,
      ts: Date.now(),
      cs: this.cloudSeq,
      ce: this.cloudEpoch,
    };
    // O toque na imagem leva o maior número de posição absoluta já enviado: as que ainda estiverem a caminho não o ultrapassam.
    if (type === 'pc.tap.v1') message['a'] = this.absSeq;
    // O total do ponteiro de agora só acompanha o que é do PC (o clique nunca passa na frente do movimento); a TV não tem ponteiro.
    if (type.startsWith('pc.')) {
      message['p'] = {
        s: this.seq,
        x: this.totals.x,
        y: this.totals.y,
        w: this.totals.w,
        h: this.totals.h,
      };
    }
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new HttpErrorResponse({ status: 504 }));
      }, ACK_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer, retryByCloud: type.startsWith('tv.') });
      try {
        link.input.send(JSON.stringify(message));
        this.usage.note(link.sessionId);
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        // O comando não saiu, mas o canal ainda se diz aberto: quem chama vai recuar para a nuvem. O canal deixa de ser o dono da
        // entrada até a nuvem terminar o que ela vai levar, senão o próximo comando sairia por ele e passaria na frente deste.
        // A nuvem também deixa de estar "quieta" a partir de agora: entre esta recusa e o pedido dela entrar em voo há passos
        // assíncronos, e um comando já à espera readotaria o canal nesse meio. A folga máxima vale até a nuvem terminar.
        this.adopted = false;
        this.lastCloudDoneAt = Date.now();
        this.cloudRtt = MAX_CLOUD_IDLE_MS;
        reject(new DirectNotSent());
      }
    });
  }

  // ---- abrir -----------------------------------------------------------------------------------

  /**
   * O que as telas abertas querem levar pelo canal agora: o PC com a tela do PC aberta e o computador conectado declarando o canal; a
   * TV com a tela da TV aberta e a TV usável. Vazio: nada a abrir.
   */
  private desiredScopes(): ReadonlySet<DirectScope> {
    const desired = new Set<DirectScope>();
    const status = this.availability.status();
    if (
      this.owners.has('pc') &&
      status?.online === true &&
      status.capabilities.includes(PC_RTC_CAPABILITY)
    ) {
      desired.add('pc');
    }
    if (this.owners.has('tv') && this.tvTarget()?.usable === true) desired.add('tv');
    return desired;
  }

  /**
   * O PC em uso já não é o deste canal: uma leitura do estado posterior à oferta diz outro PC conectado. Sem PC conectado nada
   * mudou (a API pode só ter reiniciado), e o canal segue.
   */
  private pcMoved(): boolean {
    const link = this.link;
    if (link === null || link.agentId === null) return false;
    const chosen = this.choice.id();
    if (chosen !== null) return link.agentId !== chosen;
    const status = this.availability.status();
    return (
      status?.online === true &&
      status.agentId !== undefined &&
      status !== link.statusAtAnswer &&
      status.agentId !== link.agentId
    );
  }

  private evaluate(): void {
    if (!this.wanted || this.suspended || this.revoked || this.connecting) return;
    if (this.factory === null || document.visibilityState === 'hidden') return;
    const desired = this.desiredScopes();
    if (desired.size === 0) return;
    // A API recusou a permissão do PC: sem repetição automática; só um novo pedido explícito (`retryNow`) tenta de novo.
    if (this.refused && desired.has('pc')) return;
    const link = this.link;
    if (this.open() && link !== null) {
      if (desired.has('pc') && this.pcMoved()) {
        // Para a tela é uma queda: ela solta o que segurava no PC de antes, e o canal abre outra vez já no PC em uso.
        this.teardown('rescope', { unexpected: true, renew: true });
        return;
      }
      // Alguém passou a querer algo que o canal aberto nunca pediu (a tela do PC abriu com o canal só da TV): refaz com a união.
      // O que a API já recusou não conta: ele foi pedido, e pedir de novo repetiria a recusa.
      const tvMoved = desired.has('tv') && link.tvId !== (this.tvTarget()?.tvId ?? null);
      if (tvMoved || [...desired].some((scope) => !link.requested.has(scope))) {
        this.teardown('rescope', {});
        this.attempts = 0;
        this.clearBackoff();
        queueMicrotask(() => this.evaluate());
      }
      return;
    }
    if (this.backoffTimer !== null) return;
    void this.connect(this.factory, desired);
  }

  private async connect(
    factory: () => RTCPeerConnection,
    desired: ReadonlySet<DirectScope>,
    renewal = false,
  ): Promise<void> {
    this.connecting = true;
    const account = this.account;
    let link: Link | null = null;
    const mine = () => link !== null && (this.link === link || this.standby === link);
    let stage: DirectOpenStage = 'setup';
    try {
      const connection = factory();
      const pointer = connection.createDataChannel('pointer', {
        ordered: false,
        maxRetransmits: 0,
      });
      const input = connection.createDataChannel('input', { ordered: true });
      let drop: () => void = () => undefined;
      const dropped = new Promise<never>((_, reject) => {
        drop = () => reject(new Error('link dropped'));
      });
      dropped.catch(() => undefined);
      link = {
        connection,
        pointer,
        input,
        sessionId: null,
        requested: desired,
        tvId: desired.has('tv') ? (this.tvTarget()?.tvId ?? null) : null,
        agentId: null,
        statusAtAnswer: null,
        authSent: false,
        types: new Set(),
        life: 0,
        dropped,
        drop,
      };
      if (renewal) this.standby = link;
      else this.link = link;
      this.listen(link);
      stage = 'local-offer';
      await connection.setLocalDescription(await connection.createOffer());
      await gatherDirectIce(connection);
      if (!mine() || this.session.accountId() !== account) return;
      const sdp = connection.localDescription?.sdp;
      if (!sdp) throw new Error('sem oferta');
      if (renewal) {
        // The PC ends the channel in use when this offer arrives: what it still has to answer, or holds, finishes first.
        while (mine() && !this.linkEnded && this.inFlight()) await pause(50);
        if (!mine()) return;
        this.swapping.set(true);
      }
      stage = 'offer';
      const answer = await this.signaling.offer(sdp, {
        scopes: [...desired],
        tvId: link.tvId,
      });
      if (!mine() || this.session.accountId() !== account) {
        // Fechou enquanto negociava: avisa a API (e o agente) que a sessão acabou.
        void this.signaling.close(answer.sessionId).catch(() => undefined);
        return;
      }
      link.sessionId = answer.sessionId;
      link.agentId = answer.agentId ?? null;
      const chosen = this.choice.id();
      if (chosen !== null && answer.scopes?.includes('pc') && link.agentId !== chosen) {
        // Never a command to a PC the person did not pick: this counts as a failed opening and follows its backoff.
        throw new Error('offer answered by another pc');
      }
      link.statusAtAnswer = this.availability.status();
      // A API escolheu outro PC depois da última leitura: relê o estado, para a tela mostrar o PC que recebe os comandos.
      const shown = link.statusAtAnswer?.agentId;
      if (link.agentId !== null && shown !== undefined && shown !== link.agentId) {
        void this.availability.refresh();
      }
      if (desired.has('pc') && this.owners.has('pc')) {
        // A causa da última falha fica até o canal abrir de fato (abaixo): a oferta aceita ainda não é sucesso.
        this.offerRefusal.set(null);
      }
      stage = 'remote-answer';
      await connection.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
      stage = 'channels';
      await Promise.race([this.opened(link), link.dropped]);
      if (!mine()) return;
      const ready = new Promise<void>((resolve) => {
        this.readyWaiter = resolve;
      });
      link.authSent = true;
      stage = 'auth-send';
      link.input.send(
        JSON.stringify({ k: 'auth', tok: answer.token, cs: this.cloudSeq, ce: this.cloudEpoch }),
      );
      stage = 'ready';
      await Promise.race([
        ready,
        link.dropped,
        pause(OPEN_TIMEOUT_MS).then(() => Promise.reject(new Error('sem ready'))),
      ]);
      if (!mine()) return;
      // O agente só aceita entrada depois de firmar a escala de relógio com dois sinais de vida; o canal só vale daqui.
      stage = 'clock';
      await this.syncClock(link);
      if (!mine()) return;
      if (renewal) this.retire(link);
      // Uma resposta sem a lista (uma API de antes do escopo) é só do PC, como sempre foi.
      // Uma lista nova a cada canal: é ela que avisa quem lê `pcSessionId` de que a sessão mudou.
      this.grantedScopes.set([...(answer.scopes ?? ['pc'])]);
      this.openFailure.set(null);
      this.channelTypes = link.types;
      this.onOpen(link.life);
    } catch (error) {
      if ((link !== null && !mine()) || this.session.accountId() !== account) return;
      const refusal = offerRefusalOf(error);
      if (renewal && !this.linkEnded && refusal === null && !isDirectRevoked(error)) {
        // The channel in use still serves: it stays, and the renewal tries again before its life ends.
        this.dropStandby('failed');
        this.renewTimer = setTimeout(() => {
          this.renewTimer = null;
          this.renewPending = true;
        }, RENEW_RETRY_MS);
        return;
      }
      if (desired.has('pc') && this.owners.has('pc')) {
        // The chosen PC may have been removed: the state is what tells it apart from a passing failure.
        const missing = error instanceof HttpErrorResponse && error.status === 404;
        if (missing && this.choice.id() !== null) void this.availability.refresh();
        this.offerRefusal.set(refusal);
        const cause = directOpenCauseOf(error, stage);
        this.openFailure.set(cause);
        this.telemetry.record({
          kind: 'command-failure',
          module: 'pc',
          code: `direct.${cause}`,
          transport: 'direct',
        });
      }
      if (isDirectRevoked(error) || (refusal === 'forbidden' && !desired.has('pc'))) {
        this.markRevoked();
      }
      const pcForbidden = refusal === 'forbidden' && desired.has('pc');
      const refused = pcForbidden && this.owners.has('pc');
      // O teardown zera o pedido de nova tentativa; uma aprovação que chegou durante a negociação não pode se perder.
      // Numa renovação cai também o canal de antes: para a tela é uma queda.
      if (renewal || mine()) this.teardown('failed', { keepRetry: true, unexpected: renewal });
      // Um `forbidden` do PC cuja tela fechou durante a oferta não arma o recuo: a recusa era do PC, não da TV que sobrou, e
      // o `finally` reavalia na hora só o escopo que ainda resta.
      if (refused) {
        this.refused = true;
      } else if (!pcForbidden) {
        this.scheduleRetry();
      }
    } finally {
      this.connecting = false;
      this.readyWaiter = null;
      if (this.takePendingRetry(account, link)) this.retryNow();
      if (this.open()) {
        // Uma tela abriu enquanto este canal negociava: se ela quer algo que ele não pediu, refaz agora.
        queueMicrotask(() => this.evaluate());
      } else if (link !== null && this.link !== link) {
        this.evaluate();
      }
    }
  }

  /**
   * Único lugar que zera o pedido de nova tentativa feito durante a negociação. Devolve se ele ainda vale: mesma conta, sem
   * revogação nem suspensão, PC aberto e, havendo canal, ele é o atual (ou já caiu) e, se
   * pediu a TV, a tela não passou a outra TV (ficar sem alvo não conta). Quem só quer descartar o pedido ignora o resultado.
   */
  private takePendingRetry(account: string | null, link: Link | null): boolean {
    const pending = this.retryPending;
    this.retryPending = false;
    const target = this.tvTarget();
    return (
      pending &&
      this.session.accountId() === account &&
      !this.revoked &&
      !this.suspended &&
      this.owners.has('pc') &&
      (link === null ||
        ((this.link === null || this.link === link) &&
          (!link.requested.has('tv') || target === null || link.tvId === target.tvId)))
    );
  }

  /** Something the PC has not answered yet, or holds: the channel cannot be replaced now. */
  private inFlight(): boolean {
    return this.pending.size > 0 || this.busyProbe?.() === true;
  }

  /** The channel in use ended while its replacement opens: not a drop, unless the replacement takes too long. */
  private endLink(): void {
    if (this.linkEnded) return;
    this.linkEnded = true;
    this.swapping.set(true);
    this.swapTimer = setTimeout(
      () => this.teardown('closed', { unexpected: true, keepRetry: true }),
      RENEW_SWAP_LIMIT_MS,
    );
  }

  /** The renewal can serve: it takes the place of the channel in use, which closes only now. */
  private retire(next: Link): void {
    const old = this.link;
    this.standby = null;
    this.endRenewal();
    this.link = next;
    this.attempts = 0;
    this.stopServing();
    if (old === null) return;
    this.usage.flush({ ended: old.sessionId, keepalive: false });
    this.discard(old, false, this.sendBye(old, 'renew'));
  }

  private dropStandby(reason: string): void {
    const standby = this.standby;
    this.standby = null;
    this.endRenewal();
    if (standby === null) return;
    standby.drop();
    this.discard(standby, false, standby.authSent && this.sendBye(standby, reason));
  }

  private endRenewal(): void {
    if (this.swapTimer !== null) clearTimeout(this.swapTimer);
    this.swapTimer = null;
    this.linkEnded = false;
    this.swapping.set(false);
  }

  private opened(link: Link): Promise<void> {
    const channels = [link.pointer, link.input];
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('canais não abriram')), OPEN_TIMEOUT_MS);
      const check = () => {
        if (channels.every((channel) => channel.readyState === 'open')) {
          clearTimeout(timer);
          resolve();
        }
      };
      for (const channel of channels) channel.addEventListener('open', check);
      check();
    });
  }

  private listen(link: Link): void {
    link.input.addEventListener('message', (event) => this.onInput(link, event.data));
    link.pointer.addEventListener('message', (event) => this.onPointer(link, event.data));
    const lost = () => {
      if (this.standby === link) link.drop();
      else if (this.link === link && this.standby !== null) this.endLink();
      else if (this.link === link) this.teardown('closed', { unexpected: true, keepRetry: true });
    };
    link.input.addEventListener('close', lost);
    link.pointer.addEventListener('close', lost);
    link.connection.addEventListener('connectionstatechange', () => {
      const state = link.connection.connectionState;
      if (state === 'failed' || state === 'closed' || state === 'disconnected') lost();
    });
  }

  /** Manda o par de sinais de vida que firma a escala de relógio no agente e espera ele dizer que a tem (`c` no `pong`). */
  private async syncClock(link: Link): Promise<void> {
    const synced = new Promise<void>((resolve) => {
      this.clockWaiter = resolve;
    });
    this.sendPing(link);
    const timer = setInterval(() => this.sendPing(link), 120);
    try {
      await Promise.race([
        synced,
        link.dropped,
        pause(CLOCK_TIMEOUT_MS).then(() => Promise.reject(new Error('sem relógio'))),
      ]);
    } finally {
      clearInterval(timer);
      this.clockWaiter = null;
    }
  }

  private sendPing(link: Link): void {
    const n = ++this.pingCount;
    this.pingSentAt.set(n, performance.now());
    if (this.pingSentAt.size > 8)
      this.pingSentAt.delete(this.pingSentAt.keys().next().value as number);
    if (link.pointer.readyState !== 'open') return;
    try {
      link.pointer.send(JSON.stringify({ k: 'ping', n, t: Date.now(), r: this.lastRtt }));
    } catch {
      // idem: o `close` derruba
    }
  }

  private onOpen(lifeSeconds: number): void {
    // O recuo NÃO volta ao início só porque o canal abriu (dois aparelhos se trocando abriam e perdiam o canal em laço): ele
    // recomeça quando um canal dura `STABLE_MS` (ver `teardown`).
    this.openedAt = Date.now();
    this.adopted = false;
    this.renewPending = false;
    this.seq = 0;
    this.totals = { x: 0, y: 0, w: 0, h: 0 };
    this.lastPong = Date.now();
    this.stallStrikes = 0;
    this.pingSentAt.clear();
    this.open.set(true);
    if (this.resumedAt !== null) {
      this.usage.noteResume(this.resumedAt);
      this.resumedAt = null;
    }
    this.pingTimer = setInterval(() => this.ping(), PING_MS);
    // A vida do canal é curta (a da sessão que o autorizou): abre outro um pouco antes do fim, sem ninguém notar.
    if (lifeSeconds > 0) {
      const wait = Math.max(5_000, lifeSeconds * 1000 - RENEW_MARGIN_MS);
      this.renewTimer = setTimeout(() => {
        this.renewTimer = null;
        this.renewPending = true;
      }, wait);
    }
  }

  // ---- mensagens -------------------------------------------------------------------------------

  private onInput(link: Link, data: unknown): void {
    if (this.link !== link && this.standby !== link) return;
    const message = parse(data);
    if (message?.['k'] === 'ready') {
      link.life = typeof message['life'] === 'number' ? message['life'] : 0;
      const caps = message['caps'];
      link.types = new Set(
        Array.isArray(caps) ? caps.filter((cap): cap is string => typeof cap === 'string') : [],
      );
      this.readyWaiter?.();
    } else if (message?.['k'] === 'bye') {
      const reason = typeof message['r'] === 'string' ? message['r'] : '';
      // While the renewal opens, the PC ends the channel in use by itself (`replaced` by our own offer, or its life).
      const expected =
        this.link === link &&
        this.standby !== null &&
        reason !== 'revoked' &&
        (reason !== 'replaced' || this.swapping());
      if (expected) this.endLink();
      else this.onBye(reason);
    } else if (message?.['k'] === 'ack' && typeof message['i'] === 'string') {
      const waiting = this.pending.get(message['i']);
      if (!waiting) return;
      this.pending.delete(message['i']);
      clearTimeout(waiting.timer);
      if (message['ok'] === true) waiting.resolve();
      else {
        const code = typeof message['c'] === 'string' ? message['c'] : undefined;
        // Na TV, estes dois códigos são recusas ANTES de a ponte entregar a tecla (fila cheia, limite): a nuvem repete sem duplicar.
        // Diferem de uma falha ou do silêncio depois da entrega, que seguem como resultado incerto.
        if (waiting.retryByCloud && (code === 'busy' || code === 'rate_limited')) {
          waiting.reject(new DirectRetryCloud());
        } else waiting.reject(failureFor(code));
      }
    }
  }

  /**
   * O agente diz por que fechou o canal. `replaced` (outro aparelho tomou o lugar) e `revoked` (a sessão, a senha, a conta ou
   * a permissão deixou de valer): nenhuma tentativa sozinha, só a próxima vez que a tela abrir. `lifetime`: a vida acabou, abre
   * outro já. Os demais seguem o recuo de sempre.
   */
  private onBye(reason: string): void {
    // `peer`: o agente é quem fechou e já sabe o motivo; devolver o `bye` não diria nada.
    if (reason === 'replaced') {
      this.suspended = true;
      this.teardown(reason, { unexpected: true, peer: true });
    } else if (reason === 'revoked') {
      this.markRevoked();
      this.teardown(reason, { unexpected: true, peer: true });
    } else if (reason === 'lifetime' || reason === 'rescoped') {
      // A vida acabou, ou a pessoa perdeu um dos escopos e não o acesso todo: abre outro já, só com o que ainda vale.
      this.teardown(reason, { unexpected: true, renew: true, peer: true });
    } else {
      this.teardown(reason, { unexpected: true, peer: true, keepRetry: true });
    }
  }

  private onPointer(link: Link, data: unknown): void {
    if (this.link !== link && this.standby !== link) return;
    const message = parse(data);
    if (message?.['k'] !== 'pong' || typeof message['n'] !== 'number') return;
    // Only the channel being opened waits for the clock scale.
    if (message['c'] === true && (this.standby ?? this.link) === link) this.clockWaiter?.();
    if (this.standby === link) return;
    this.lastPong = Date.now();
    this.stallStrikes = 0;
    const sent = this.pingSentAt.get(message['n']);
    if (sent !== undefined) {
      this.pingSentAt.delete(message['n']);
      this.lastRtt = Math.max(0, Math.round(performance.now() - sent));
      this.rtt.set(this.lastRtt);
      const sessionId = this.pcSessionId();
      if (sessionId !== null) this.pointerSamples.next({ sessionId, milliseconds: this.lastRtt });
    }
  }

  private emitPointer(link: Link, heartbeat: boolean): void {
    if (link.pointer.readyState !== 'open' || link.pointer.bufferedAmount > MAX_BUFFERED_BYTES)
      return;
    const { x, y, w, h } = this.totals;
    const message: Record<string, unknown> = { k: 'ptr', s: this.seq, x, y, w, h };
    if (heartbeat) message['hb'] = 1;
    try {
      link.pointer.send(JSON.stringify(message));
    } catch {
      // o canal fechou agora: o `close` já derruba o estado
    }
  }

  private ping(): void {
    const link = this.link;
    if (!link || !this.open() || this.linkEnded) return;
    if (Date.now() - this.lastPong > STALL_MS) {
      // A primeira amostra só avisa (o sinal de vida logo abaixo é o teste); a segunda seguida derruba o canal.
      this.stallStrikes++;
      if (this.stallStrikes >= STALL_CONFIRMATIONS) {
        if (this.standby !== null) this.endLink();
        else this.teardown('stalled', { unexpected: true });
        return;
      }
    } else {
      this.stallStrikes = 0;
    }
    // O canal pediu renovação (vida perto do fim) e nada está segurado: troca agora, de modo transparente.
    if (this.renewPending && !this.inFlight()) this.renew();
    this.sendPing(link);
  }

  /** Opens the next channel with the one in use still serving; hidden, there is nothing to renew for. */
  private renew(): void {
    if (this.factory === null || this.connecting || document.visibilityState === 'hidden') return;
    const desired = this.desiredScopes();
    if (desired.size === 0) return;
    this.renewPending = false;
    void this.connect(this.factory, desired, true);
  }

  // ---- fechar ----------------------------------------------------------------------------------

  /**
   * Fecha o canal e devolve tudo à nuvem. O que estava no canal sem resposta fica incerto (504, nunca reenviado). `unexpected`
   * é a queda que a tela não pediu: ela solta o que o PC segurava e o canal volta a tentar com recuo.
   */
  private teardown(
    reason: string,
    options: {
      readonly keepalive?: boolean;
      readonly unexpected?: boolean;
      readonly quiet?: boolean;
      /** A vida do canal acabou: abre outro na hora, sem recuo. */
      readonly renew?: boolean;
      /** Quem fechou foi o agente (o `bye` dele): não há motivo a devolver. */
      readonly peer?: boolean;
      /** Um pedido de nova tentativa feito durante a negociação sobrevive a este fechamento (uma falha recuperável). */
      readonly keepRetry?: boolean;
    },
  ): void {
    if (options.keepRetry !== true) this.takePendingRetry(this.account, this.link);
    this.dropStandby(reason);
    const link = this.link;
    if (link === null) return;
    this.link = null;
    link.drop();
    const wasOpen = this.open();
    const lived = wasOpen ? Date.now() - this.openedAt : 0;
    this.open.set(false);
    this.grantedScopes.set([]);
    this.rtt.set(null);
    this.channelTypes = new Set();
    this.stopServing();
    // A abertura encerrada pelo `bye` `revoked` do agente ou pela conexão que caiu deste lado não passa pelo `catch` do
    // `connect` (o link já saiu): a causa da falha de abertura sai aqui, na hora em que o canal fechou.
    let dropped: DirectOpenCause | null = null;
    if (reason === 'revoked') dropped = 'access-lost';
    else if (options.unexpected === true && options.peer !== true) dropped = 'connection-failed';
    if (dropped !== null && !wasOpen && this.connecting) {
      if (link.requested.has('pc') && this.owners.has('pc')) {
        this.openFailure.set(dropped);
        this.telemetry.record({
          kind: 'command-failure',
          module: 'pc',
          code: `direct.${dropped}`,
          transport: 'direct',
        });
      }
    }
    // O uso do canal que ainda não foi contado à API sai agora, com a sessão que fecha.
    this.usage.flush({ ended: link.sessionId, keepalive: options.keepalive === true });
    // O agente rotula como "falha" o canal que o par fecha: o motivo daqui (`hidden`, `stopped`, `stalled`...) vai antes.
    const said = link.authSent && options.peer !== true && this.sendBye(link, reason);
    this.discard(link, options.keepalive === true, said);
    if (options.unexpected === true && wasOpen) {
      for (const listener of [...this.lostListeners]) listener();
    }
    // A queda que a tela não pediu volta a tentar com recuo (5, 15, 60 s), tenha o canal chegado a abrir ou não. Um canal que
    // durou o bastante provou que funciona e zera o recuo; um que caiu logo (dois aparelhos disputando) o faz crescer.
    if (options.unexpected === true) {
      if (lived >= STABLE_MS) this.attempts = 0;
      if (options.renew === true) {
        this.attempts = 0;
        this.clearBackoff();
        queueMicrotask(() => this.evaluate());
      } else {
        this.scheduleRetry(reason);
      }
    }
  }

  /** Stops the timers of the channel in use; what it had not answered is uncertain (504, never sent again). */
  private stopServing(): void {
    this.adopted = false;
    this.renewPending = false;
    if (this.renewTimer !== null) clearTimeout(this.renewTimer);
    this.renewTimer = null;
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.pingTimer = null;
    if (this.tailTimer !== null) clearTimeout(this.tailTimer);
    this.tailTimer = null;
    this.pingSentAt.clear();
    for (const [, waiting] of this.pending) {
      clearTimeout(waiting.timer);
      waiting.reject(new HttpErrorResponse({ status: 504 }));
    }
    this.pending.clear();
  }

  /**
   * Diz ao agente por que este lado fecha o canal (`{"k":"bye","r":motivo}`), só com o canal de entrada aberto. Melhor esforço:
   * ao sair da página pode não chegar. Um agente anterior conta a mensagem como uma recusa qualquer e segue (o canal fecha
   * logo depois), então não depende de capacidade. Leva só o motivo, nunca dado da pessoa nem tecla.
   */
  private sendBye(link: Link, reason: string): boolean {
    if (link.input.readyState !== 'open') return false;
    try {
      link.input.send(JSON.stringify({ k: 'bye', r: reason }));
      return true;
    } catch {
      return false;
    }
  }

  private discard(link: Link, keepalive = false, said = false): void {
    // Com o `bye` enviado, o canal do ponteiro e a conexão esperam um instante (o `bye` vai no canal de entrada, que fecha já: o
    // agente leria o fim do ponteiro antes dele e daria o canal por caído); sem ele, tudo fecha na hora.
    const closeRest = () => {
      try {
        link.pointer.close();
        link.connection.close();
      } catch {
        // já estava fechado
      }
    };
    try {
      link.input.close();
    } catch {
      // já estava fechado
    }
    if (said) {
      const timer = setTimeout(() => {
        this.delayedCloses.delete(timer);
        closeRest();
      }, BYE_FLUSH_MS);
      this.delayedCloses.set(timer, closeRest);
    } else closeRest();
    if (link.sessionId !== null) {
      this.closing = this.signaling.close(link.sessionId, keepalive).catch(() => undefined);
      link.sessionId = null;
    }
  }

  private markRevoked(): void {
    this.takePendingRetry(this.account, this.link);
    this.revoked = true;
    this.revokedAtExpiry = this.session.expiresAt();
  }

  private scheduleRetry(reason?: string): void {
    if (!this.wanted || this.suspended || this.revoked || this.backoffTimer !== null) return;
    const now = Date.now();
    // O canal que PAROU (não o que falhou ao abrir) volta logo, uma vez por vida estável: não conta no recuo.
    const quick =
      reason === 'stalled' && this.attempts === 0 && now - this.lastStalledRetryAt >= STABLE_MS;
    let wait = STALLED_FIRST_RETRY_MS;
    if (quick) {
      this.lastStalledRetryAt = now;
    } else {
      wait = DIRECT_BACKOFF_MS[Math.min(this.attempts, DIRECT_BACKOFF_MS.length - 1)] ?? 60_000;
      this.attempts++;
    }
    this.backoffTimer = setTimeout(() => {
      this.backoffTimer = null;
      this.evaluate();
    }, wait);
  }

  private clearBackoff(): void {
    if (this.backoffTimer !== null) clearTimeout(this.backoffTimer);
    this.backoffTimer = null;
  }
}

function parse(data: unknown): Record<string, unknown> | null {
  if (typeof data !== 'string') return null;
  try {
    const value: unknown = JSON.parse(data);
    return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
