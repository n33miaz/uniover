import type { SessionUser } from './session-state';

/**
 * Mesmas permissões, comparadas pelo conteúdo e sem depender da ordem: a API devolve uma lista nova a cada leitura de
 * `/me`, e o que importa para a tela é o conjunto. Ausente e vazia valem o mesmo (resposta antiga, sem a lista).
 */
export function samePermissions(
  a: readonly string[] | null | undefined,
  b: readonly string[] | null | undefined,
): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left === right) return true;
  const unique = new Set(left);
  if (unique.size !== new Set(right).size) return false;
  return right.every((permission) => unique.has(permission));
}

/**
 * Mesma conta, campo a campo (as permissões pelo conteúdo): reler `/me` sem mudança não deve avisar ninguém. Lista
 * ausente e lista vazia só valem o mesmo para `samePermissions`: aqui diferem, porque "não sei o que a conta pode" e
 * "a conta não pode nada" levam a telas diferentes (a primeira nunca manda a pessoa para "sem acesso").
 */
export function sameUser(a: SessionUser | null, b: SessionUser | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.email === b.email &&
    a.displayName === b.displayName &&
    a.role === b.role &&
    a.displayNameConfirmed === b.displayNameConfirmed &&
    (a.permissions == null) === (b.permissions == null) &&
    samePermissions(a.permissions, b.permissions) &&
    samePermissions(a.manages, b.manages)
  );
}
