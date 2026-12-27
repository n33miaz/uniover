import { InjectionToken } from '@angular/core';
import { LOGOUT_WAIT_MS } from './auth-api';

export interface AuthConfig {
  /**
   * Quanto o app espera a primeira renovação antes de abrir a casca em "sessão a confirmar". Curto de propósito:
   * um servidor dormindo pode segurar a resposta por minutos e a tela não pode esperar por isso. A renovação
   * continua em segundo plano e corrige o estado quando termina.
   */
  readonly initTimeoutMs: number;
  /**
   * Quanto quem precisa do token espera por uma renovação. O proxy segura pedidos abertos enquanto o servidor é trocado: passado
   * o limite, quem espera recebe "sem resposta". A renovação e o bloqueio entre abas seguem, e a resposta atrasada ainda vale.
   */
  readonly renewWaitMs: number;
  /** Quanto o "Sair" espera o servidor antes de limpar a tela; a marca da saída pendente faz o resto depois. */
  readonly logoutWaitMs: number;
  /** Espera antes de repetir o refresh que deu 409 (a outra aba acabou de girar o cookie). */
  readonly conflictRetryMs: number;
  /**
   * Espera até a repetição rápida quando a resposta do refresh não chegou (rede, página suspensa). Precisa passar da
   * tolerância de giro simultâneo da API (3 s): antes disso o token antigo ainda é tratado como giro de outra aba (409)
   * e a repetição não adianta. A repetição é a recuperação (desafio, prova, refresh), nunca o mesmo cookie de novo.
   */
  readonly lostResponseRetryMs: number;
  /** Teto das pausas crescentes entre as tentativas de renovar depois de uma que não teve resposta útil. */
  readonly pendingRetryMs: number;
  /** Fração da validade do token em que o refresh é agendado. */
  readonly renewAtRatio: number;
  /** Se o token vence em menos que isto, renovar antes de usar (e ao voltar para a aba). */
  readonly minLeadMs: number;
  /**
   * Idade máxima da última leitura de `/me` para o gatilho "voltei para a tela". A API reavalia as permissões com cache
   * de 30 s: reler antes disso não traria nada novo, só gasto de rede.
   */
  readonly userMaxAgeMs: number;
  /** Piso entre duas leituras de `/me` provocadas por um 403 de acesso: a recusa pode desmentir a tela, mas nunca vira tempestade. */
  readonly userMinGapMs: number;
}

export const AUTH_CONFIG = new InjectionToken<AuthConfig>('AUTH_CONFIG', {
  providedIn: 'root',
  factory: () => ({
    initTimeoutMs: 3_000,
    renewWaitMs: 15_000,
    logoutWaitMs: LOGOUT_WAIT_MS,
    conflictRetryMs: 250,
    lostResponseRetryMs: 6_000,
    pendingRetryMs: 15_000,
    renewAtRatio: 0.8,
    minLeadMs: 60_000,
    userMaxAgeMs: 30_000,
    userMinGapMs: 5_000,
  }),
});
