/** Fase visual do ponto: cor e forma. Cada fase tem uma forma própria, para a cor não ser a única pista. */
export type TvPhase =
  | 'connected'
  | 'sleeping'
  | 'connecting'
  | 'no-reply'
  | 'agent-off'
  | 'pc-off'
  | 'offline'
  | 'attention';
