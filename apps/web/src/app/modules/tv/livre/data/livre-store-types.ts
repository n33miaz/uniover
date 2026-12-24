/** O que está em andamento: um pedido por vez, porque cada um mexe numa TV real e os longos levam dezenas de segundos. */
export type LivreAction =
  | 'refresh'
  | 'apply'
  | 'install'
  | 'update'
  | 'set-home'
  | 'restore'
  | 'sleep'
  | 'sleep-time'
  | 'show'
  | 'photo';

export interface LivreNotice {
  readonly kind: 'ok' | 'error';
  readonly text: string;
}

/** Por que a tela não deixa mexer na TV: `unsupported` (a TV não é compatível) ou `offline` (o agente não está ao alcance). */
export type LivreBlock = 'unsupported' | 'offline';

/** Falha que nasce na própria tela (a foto não pôde ser lida), com a frase já pronta. */
export class LocalFailure extends Error {}

/** O pedido era de uma conta ou TV que já não está na tela: o que ele trouxer (sucesso ou erro) não vale mais. */
export class StaleRequest extends Error {}
