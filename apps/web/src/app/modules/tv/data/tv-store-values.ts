import { TvFailure, forbiddenMessage } from './tv-errors';
import { TV_STREAM_EVENTS } from './tv-types';

export type TvLink = 'ok' | 'waking' | 'offline';
export type TvStreamStatus = 'connecting' | 'live' | 'reconnecting';

/** Resultado mais recente recebido nesta tela; o relatório completo permanece na API para consultas posteriores. */
export interface TvLastCleanup {
  readonly at: Date;
  readonly freedMb: number | null;
  readonly result: 'completed' | 'skipped';
  readonly reason: string | null;
}

/** Limite do texto digitado, o mesmo da API (caracteres Unicode, não unidades UTF-16). */
export const TV_TEXT_MAX = 200;

export const STREAM_EVENTS = [
  TV_STREAM_EVENTS.state,
  TV_STREAM_EVENTS.shortcuts,
  TV_STREAM_EVENTS.watchdog,
  // O `StreamService` liga um ouvinte para cada nome pedido: "open" e "error" chegam como eventos e dão o
  // "reconectando" sem o core precisar expor o estado da conexão.
  'open',
  'error',
];

/**
 * Texto digitado válido para a API: 0 a 200 caracteres, sem quebra de linha nem outros caracteres de controle. O vazio
 * é válido: significa "apague o que o agente digitou", e é como o campo da TV esvazia quando se apaga o texto.
 */
export function isValidTvText(text: string): boolean {
  if ([...text].length > TV_TEXT_MAX) return false;
  // eslint-disable-next-line no-control-regex
  return !/[\u0000-\u001f\u007f-\u009f]/.test(text);
}

/** A conta não tem a permissão do comando (a tela não o oferece; isto cobre a troca de permissões com a tela aberta). */
export function forbidden(): TvFailure {
  return {
    kind: 'forbidden',
    message: forbiddenMessage(),
    retryAfterSeconds: null,
    help: 'forbidden',
  };
}

export function parse(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}
