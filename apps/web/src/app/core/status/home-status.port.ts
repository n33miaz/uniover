import { Signal } from '@angular/core';

export type AgentState = 'unknown' | 'online' | 'offline';
export type WatcherState = 'unknown' | 'ok' | 'alert';

/** How many devices of one kind the account can use, and how many of them answer. */
export interface DeviceCount {
  readonly online: number;
  readonly total: number;
}

/** O que a faixa de informações da Início precisa saber. */
export interface HomeStatus {
  /** Nome para a saudação; `null` até haver sessão. */
  readonly userName: string | null;
  /** Whether some PC or TV the account can use answers now, whichever it is. */
  readonly agent: AgentState;
  readonly watcher: WatcherState;
  readonly serviceDown: boolean;
  /** The account has some PC or TV, its own or shared with it? `false`: no icon; `null`: not known yet. */
  readonly agentLinked: boolean | null;
  /** The counts behind `agent`; absent while it is only remembered or not known. */
  readonly pcs?: DeviceCount;
  readonly tvs?: DeviceCount;
}

/**
 * Porta de leitura do estado da casa. A Início depende só dela; quem fala com a API e com o fluxo em tempo real é o
 * adaptador registrado na composição do app, e os testes da tela trocam por um duplo. Sem dado, o adaptador diz
 * "sem dados" em vez de inventar um estado.
 */
export abstract class HomeStatusPort {
  abstract readonly status: Signal<HomeStatus>;
  /** Só fica verdadeiro após uma espera curta sem nenhum estado salvo para desenhar. */
  abstract readonly loading: Signal<boolean>;

  /**
   * A tela chama ao aparecer: enquanto houver quem acompanhe, o adaptador mantém o estado fresco (e só então
   * consulta a API ou abre o fluxo). Devolve a função que encerra o acompanhamento, para a tela chamar ao sair.
   */
  abstract watch(): () => void;
}
