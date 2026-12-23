/**
 * A TV é da própria conta? A API só diz o computador que controla uma TV a quem é dono dela: sem ele, a TV só foi
 * compartilhada com a conta, que a vê mas não a gerencia.
 */
export function isOwnTv<T extends { readonly agentSlug: string | null }>(
  tv: T,
): tv is T & { readonly agentSlug: string } {
  return tv.agentSlug !== null;
}
