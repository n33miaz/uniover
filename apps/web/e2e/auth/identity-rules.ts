import { ALL_PERMISSIONS } from './identity-fixtures';

/** As ações da TV: cada uma só vale com o módulo da TV. */
const TV_ACTIONS: readonly string[] = ALL_PERMISSIONS.filter((p) => p.startsWith('tv:'));

/**
 * As regras da API para uma lista de permissões (criar convite e mudar as de um convidado), com os mesmos textos:
 * obrigatória, só do catálogo, ao menos um módulo e toda ação da TV com o módulo dela. Devolve os erros ou `null`.
 */
export function permissionErrors(requested: unknown): string[] | null {
  if (!Array.isArray(requested)) return ['Informe a lista de permissões.'];
  const errors: string[] = [];
  const list = requested as string[];
  if (list.some((p) => !(ALL_PERMISSIONS as readonly string[]).includes(p))) {
    errors.push('A lista tem uma permissão que não existe.');
  }
  if (!list.some((p) => p.startsWith('module:'))) {
    errors.push('Escolha ao menos um módulo (TV, Treino ou PC) para dar acesso.');
  }
  if (list.some((p) => TV_ACTIONS.includes(p)) && !list.includes('module:tv')) {
    errors.push('Uma permissão da TV precisa do módulo da TV na lista.');
  }
  if ((list.includes('pc:screen') || list.includes('pc:files')) && !list.includes('module:pc')) {
    errors.push('A tela do PC precisa do módulo PC na lista.');
  }
  return errors.length > 0 ? errors : null;
}

/** A lista na ordem do catálogo e sem repetidas, como a API a grava e devolve. */
export function inCatalogOrder(list: string[]): string[] {
  return ALL_PERMISSIONS.filter((p) => list.includes(p));
}

type NameResult = { ok: true; name: string } | { ok: false; message: string };

/**
 * As regras de nome da API, resumidas (as mensagens são as dela): Unicode composto, espaços das pontas e repetidos
 * limpos, de 1 a 60 caracteres (pontos de código), sem caractere de controle nem invisível e com alguma letra, número
 * ou símbolo.
 */
export function normalizeName(raw: unknown): NameResult {
  const empty = { ok: false, message: 'Informe seu nome.' } as const;
  if (typeof raw !== 'string') return empty;
  const name = raw.normalize('NFC').replace(/\s+/gu, ' ').trim();
  if (/[\p{Cc}\p{Cf}]/u.test(name)) {
    return {
      ok: false,
      message:
        'Use só letras, números, espaços e emojis comuns, sem caracteres invisíveis ou de controle.',
    };
  }
  if (!/[\p{L}\p{N}\p{S}]/u.test(name)) return empty;
  if (Array.from(name).length > 60) {
    return { ok: false, message: 'O nome pode ter até 60 caracteres.' };
  }
  return { ok: true, name };
}
