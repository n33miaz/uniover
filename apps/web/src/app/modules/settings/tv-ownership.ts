/**
 * A TV é da própria conta? A API só diz o computador que controla uma TV a quem é dono dela: sem ele, a TV só foi
 * compartilhada com a conta, que a vê mas não a gerencia. A TV sem computador não tem o que dizer, e a API a marca como da
 * conta em `isOwner`.
 */
export function isOwnTv(tv: {
  readonly agentSlug: string | null;
  readonly isOwner?: boolean;
}): boolean {
  return tv.isOwner === true || tv.agentSlug !== null;
}
