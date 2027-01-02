import { computed, inject } from '@angular/core';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { readAsOff, silentTvFix } from './tv-hidden';
import { TvSelection } from './tv-selection';
import type { TvStorePhone } from './tv-store-phone';
import type { TvLink } from './tv-store';
import { type TvState, dayClockText } from './tv-types';

/**
 * Chip de estado do cabeçalho. `hibernating` é "controle dormindo": a TV não está desligada, só a sessão dorme. `loading`
 * é "ainda não sei" (sem leitura, reconectando, servidor acordando): a tela o mostra verde, como o controle pronto.
 * `unresponsive` é a leitura que passou do prazo sem resposta; `pc-off` é o computador do agente CONFIRMADO desligado
 * (fora da graça de presença da API, com o "desde quando" conhecido); `agent-off`, o agente fora sem esse detalhe.
 * `permission-needed` é o PC no ar e a TV achada, sem o "Permitir" de ninguém na tela dela.
 * `app-unpaired` e `app-only` são de uma TV da conta sem PC, que só o app alcança: este celular ainda pode parear com ela, ou
 * a página não está num app que a controle.
 * `tv-off` é a TV desligada: ela mesma diz isso ou não responde ao celular que a controla (aí `unanswered` separa o que se diz
 * dela). `tv-unreachable` é o PC no ar sem a TV, onde só ele a controla.
 * `tv-waking` é a TV ligando: o agente abre a sessão e ela ainda não respondeu (não é erro: o comando espera).
 */
export type TvStatus =
  | 'unconfigured'
  | 'not-paired'
  | 'offline'
  | 'loading'
  | 'unresponsive'
  | 'pc-off'
  | 'agent-off'
  | 'tv-off'
  | 'tv-unreachable'
  | 'permission-needed'
  | 'hot'
  | 'hibernating'
  | 'tv-waking'
  | 'app-unpaired'
  | 'app-only';

/** Where a TV without a PC works, for who is not there. */
export function appOnlyText(): string {
  return $localize`:@@tv.reason.app-only:Esta TV funciona só pelo app Android, num celular na mesma rede que ela.`;
}

/** The TV has a PC, which is on another TV now. */
export function awayText(): string {
  return $localize`:@@tv.reason.away:O PC desta TV está em outra TV agora.`;
}

/** What a TV that is off means, for the panel of the status, the help sheet and a screen reader. */
export function tvOffText(): string {
  return $localize`:@@tv.reason.tv-off:A TV está desligada ou fora da rede.`;
}

/** What the status needs from the store that owns it. */
export interface TvStoreStatusHost {
  /** What the store holds still belongs to the account of the session. */
  readonly currentAccount: () => boolean;
  /** The store knows whose account it serves. */
  readonly identified: () => boolean;
  /** The TV list of a new account has not arrived yet. */
  readonly listFirst: () => boolean;
  /** How the server is reached now. */
  readonly link: () => TvLink;
  /** The last state received for the TV in use. */
  readonly state: () => TvState | null;
  /** The server said that no computer is set up. */
  readonly notConfigured: () => boolean;
  /** A command or a reading confirmed the agent is down. */
  readonly agentUnavailable: () => boolean;
  /** The first reading of the state missed its deadline. */
  readonly readTimedOut: () => boolean;
  /** The TV has been turning on for too long. */
  readonly wakingTimedOut: () => boolean;
  /** When the last state was seen, as the screen writes it. */
  readonly seenAtText: () => string | null;
  /** The TVs the app controls from the phone itself. */
  readonly phone: TvStorePhone;
}

/**
 * What the screen says about the TV in use: the status, whether a command can leave and why it cannot. Everything here is
 * derived from what the store holds.
 *
 * Created by the store, in its injection context.
 */
export class TvStoreStatus {
  private readonly selection = inject(TvSelection);
  private readonly permission = inject(TvPermissionService);

  constructor(private readonly host: TvStoreStatusHost) {}

  /** "PC Desligado desde 28/10 19:24" (horário local); `null` se o servidor não sabe desde quando. */
  readonly agentOffText = computed<string | null>(() => {
    const since = dayClockText(this.host.state()?.offlineSince ?? null);
    return since ? $localize`:@@tv.status.pc-off-since:PC Desligado desde ${since}:since:` : null;
  });

  /** A TV em uso está entre as que a API diz que ainda precisam do "Permitir". */
  private readonly permissionMissing = computed(() => {
    const id = this.selection.selected()?.id;
    return id !== undefined && this.permission.pending().some((tv) => tv.tvId === id);
  });

  /** O que o último estado recebido diz (`null` se nunca chegou um); vale também sem rede, como "visto às". */
  readonly lastKnownStatus = computed<TvStatus | null>(() => {
    if (!this.host.currentAccount()) return null;
    const state = this.host.state();
    if (!state) return null;
    if (!state.agentOnline) return 'agent-off';
    // O agente está no ar e disse que não tem sessão com a TV: quem não alcança a TV é o PC (TV desligada, fora da rede
    // dele ou em outra rede). Não é "computador desligado".
    // Se a TV só espera o "Permitir" na tela dela, o que falta é isso, e não a rede.
    if (state.connection === 'disconnected') {
      return this.permissionMissing() ? 'permission-needed' : 'tv-unreachable';
    }
    if (state.connection === 'not_paired') return 'not-paired';
    if (state.connection === 'waking') return 'tv-waking';
    if (state.connection === 'unknown') return 'loading';
    return state.connection === 'hibernating' ? 'hibernating' : 'hot';
  });

  /**
   * O que a tela mostra. É otimista de propósito: o que ainda não é falha CONFIRMADA conta como pronto (`loading` e a
   * sessão acordando saem verdes). Só viram outra coisa a falta de rede, a falta de agente configurado, o agente que a
   * API deu como fora (`pc-off`, com o "desde quando"; `agent-off`, sem ele) e a primeira leitura que passou do prazo
   * (`unresponsive`). O servidor acordando não prova falha nenhuma: fica verde até a resposta.
   */
  readonly status = computed<TvStatus>(() => {
    const phone = this.host.phone;
    if (phone.turningOn()) return 'tv-waking';
    if (phone.carries()) return phone.saysOff() ? 'tv-off' : 'hot';
    if (this.host.link() === 'offline') return phone.unreachedStatus(false, true) ?? 'offline';
    const unreached = phone.unreachedStatus(
      this.host.state()?.agentOnline === true,
      this.pcWithoutTv() && phone.paired(),
    );
    if (unreached) return unreached;
    if (this.host.currentAccount() && this.host.notConfigured()) return 'unconfigured';
    if (this.host.link() === 'waking') return 'loading';
    if (this.pcOffConfirmed()) return 'pc-off';
    const known = this.lastKnownStatus();
    if (known === 'agent-off' || this.host.agentUnavailable()) return 'agent-off';
    if (known === null) {
      return this.host.currentAccount() && this.host.readTimedOut() ? 'unresponsive' : 'loading';
    }
    if (known === 'tv-waking' && this.host.wakingTimedOut()) return 'unresponsive';
    if (this.saysOff()) return 'tv-off';
    // Sessão dormindo é só o controle poupando a TV: o primeiro toque acorda. Pedido do dono: verde, como ligado.
    return known === 'hibernating' ? 'hot' : known;
  });

  /** The PC of the TV cannot take a command to it now, for whatever reason. */
  private readonly pcWithoutTv = computed(() => {
    const state = this.host.state();
    return (
      this.host.notConfigured() ||
      this.host.agentUnavailable() ||
      (state !== null &&
        (!state.agentOnline ||
          state.connection === 'disconnected' ||
          state.connection === 'not_paired'))
    );
  });
  /** The PC reaches the TV, which says that it is off (standby and the Sleep Mode are not that). */
  private readonly saysOff = computed(() => {
    const state = this.host.state();
    return state?.power === 'off' && (state.link ?? 'tv_off') === 'tv_off';
  });
  /** The TV is off but still takes commands: the phone or the PC has the session with it. */
  readonly offWithinReach = computed(
    () =>
      this.status() === 'tv-off' &&
      (this.host.phone.carries() || (this.saysOff() && !this.pcWithoutTv())),
  );

  /** `tv-off` only because the TV does not answer the phone: its power was not read, so no text calls it off. */
  readonly unanswered = computed(() => {
    const phone = this.host.phone;
    return (
      this.status() === 'tv-off' &&
      !phone.carries() &&
      !this.saysOff() &&
      !readAsOff(this.selection.selected()?.link, phone.tv()?.status)
    );
  });

  /** O PC do agente está confirmado desligado: a API deu o agente como fora da graça e disse desde quando. */
  private readonly pcOffConfirmed = computed(() => {
    const state = this.host.state();
    return (
      this.host.currentAccount() && state !== null && !state.agentOnline && !!state.offlineSince
    );
  });
  /** A tela é a do PC desligado: teclas cinza e tracejadas, que só tentam de novo, e a faixa no alto. */
  readonly pcOff = computed(() => this.status() === 'pc-off');

  /**
   * Dá para mandar comando: há rede, há agente configurado e ele não foi dado como desligado. O servidor acordando e a
   * primeira leitura em curso NÃO bloqueiam: o toque sai e espera (a API espera o agente até 25 s).
   */
  readonly canSend = computed(() => {
    if (!this.host.currentAccount() || !this.host.identified() || this.host.listFirst())
      return false;
    if (this.host.phone.carries()) return true;
    if (this.host.phone.only()) return this.host.phone.accepts();
    if (this.host.link() === 'offline') return false;
    return (
      !this.host.notConfigured() &&
      !this.host.agentUnavailable() &&
      this.host.state()?.connection !== 'not_paired' &&
      this.host.state()?.agentOnline !== false
    );
  });

  /** No key has a way out now, so a tap on any of them is a new try: the PC is off, or the TV does not answer the phone. */
  readonly tapRetries = computed(
    () => this.pcOff() || (!this.canSend() && this.host.phone.paired()),
  );
  /** Os botões respondem ao toque: mandam o comando ou pedem para tentar de novo. */
  readonly keysLive = computed(() => this.canSend() || this.tapRetries());

  /**
   * Por que os botões estão desabilitados (sem falsa promessa); `null` quando estão ativos. A leitura sem resposta é a
   * exceção: os botões seguem ativos, mas a linha de aviso oferece tentar de novo.
   */
  readonly disabledReason = computed<string | null>(() => {
    const status = this.status();
    if (status === 'tv-off') return this.unanswered() ? silentTvFix() : tvOffText();
    if (this.host.phone.turningOn()) {
      return $localize`:@@tv.reason.phone-waking:Ligando a TV. Aguarde a resposta dela.`;
    }
    if (this.host.phone.needsPermission() && !this.canSend()) {
      return $localize`:@@tv.reason.local-network:Permita que o uniover acesse os dispositivos da rede nas configurações do celular.`;
    }
    // The phone is still trying its TV.
    if (status === 'loading' && this.tapRetries()) return null;
    if (this.canSend()) {
      switch (status) {
        case 'unresponsive':
          return $localize`:@@tv.reason.unresponsive:O controle não recebeu resposta. Tente de novo.`;
        case 'tv-waking':
          return $localize`:@@tv.reason.waking:TV ligando… Os botões já funcionam e esperam a TV responder.`;
        case 'tv-unreachable':
          return $localize`:@@tv.reason.tv-unreachable:Não alcançamos a TV`;
        case 'permission-needed':
          return $localize`:@@tv.reason.permission-needed:Falta escolher Permitir na tela da TV.`;
        default:
          return null;
      }
    }
    if (this.host.link() === 'offline') {
      const seen = this.host.seenAtText();
      return seen
        ? $localize`:@@tv.reason.offline-seen:Sem rede: o controle precisa de internet. Estado visto às ${seen}:time:.`
        : $localize`:@@tv.reason.offline:Sem rede: o controle precisa de internet.`;
    }
    if (status === 'app-only') {
      return this.selection.selected()?.away ? awayText() : appOnlyText();
    }
    if (status === 'app-unpaired') {
      return $localize`:@@tv.reason.app-unpaired:Este celular ainda não foi pareado com esta TV.`;
    }
    if (this.host.phone.unread() || status === 'unresponsive') {
      return $localize`:@@tv.reason.unresponsive:O controle não recebeu resposta. Tente de novo.`;
    }
    if (this.lastKnownStatus() === 'not-paired' || status === 'not-paired') {
      return $localize`:@@tv.reason.not-paired:A TV não está pareada.`;
    }
    return this.host.currentAccount() && this.host.notConfigured()
      ? $localize`:@@tv.reason.not-configured:Nenhum computador foi configurado para controlar a TV.`
      : (this.agentOffText() ??
          $localize`:@@tv.reason.agent-off:O computador que controla a TV está desligado, então os botões não funcionam agora.`);
  });
}
