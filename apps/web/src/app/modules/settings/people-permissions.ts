import { permissionLabels } from './settings-titles';

export const TV_MODULE = 'module:tv';
export const TRAINING_MODULE = 'module:training';
export const SHOPPING_MODULE = 'module:shopping';
export const PC_MODULE = 'module:pc';
/** Ver a tela do PC ao vivo: só vale com o controle do PC (a API recusa a lista que a traga sem ele). */
export const PC_SCREEN = 'pc:screen';
/** Trocar arquivos com o PC que a própria pessoa conectou: só vale com o controle do PC, como a tela. */
export const PC_FILES = 'pc:files';
/** Usar o ar-condicionado, com a conta da marca que a própria pessoa conecta. */
export const CLIMATE_MODULE = 'module:climate';
/** Usar o robô aspirador que a própria pessoa conecta, só pelo app no Android. */
export const VACUUM_MODULE = 'module:vacuum';

/** As ações da TV: cada uma só vale com o módulo da TV (a API recusa a lista que traga uma sem ele). */
export const TV_ACTIONS = [
  'tv:control',
  'tv:power',
  'tv:launch',
  'tv:edit-shortcuts',
  'tv:history',
] as const;

/**
 * A permissão legada do histórico. O histórico das TVs é só do administrador: nenhuma tela mostra esta permissão e a API não
 * a usa para nada. Ela continua no catálogo só porque convites e concessões já gravados a carregam, e porque o modelo "só
 * controlar a TV" da API ainda a inclui; por isso a tela a preserva e compara modelos sem olhar para ela.
 */
export const LEGACY_HISTORY = 'tv:history';

/** O que o seletor oferece como ação da TV: tudo, menos a permissão legada do histórico (quem usa a TV não sabe dele). */
export const TV_PICKER_ACTIONS: readonly string[] = TV_ACTIONS.filter(
  (action) => action !== LEGACY_HISTORY,
);

/** O catálogo fechado de permissões da API, na ordem em que ela o devolve (a mesma ordem vale para o que a tela envia). */
export const CATALOG: readonly string[] = [
  TV_MODULE,
  ...TV_ACTIONS,
  TRAINING_MODULE,
  SHOPPING_MODULE,
  PC_MODULE,
  PC_SCREEN,
  PC_FILES,
  CLIMATE_MODULE,
  VACUUM_MODULE,
];

const MODULES: readonly string[] = [
  TV_MODULE,
  TRAINING_MODULE,
  SHOPPING_MODULE,
  PC_MODULE,
  CLIMATE_MODULE,
  VACUUM_MODULE,
];

/** O que só entra interruptor por interruptor: nenhum modelo pronto liga, nem o "acesso completo". */
const ONE_BY_ONE: readonly string[] = [CLIMATE_MODULE, VACUUM_MODULE];

/** Tudo o que o seletor mostra como interruptor: o catálogo sem a permissão legada do histórico. */
export const OFFERED: readonly string[] = CATALOG.filter(
  (permission) => permission !== LEGACY_HISTORY,
);

/** Modelo "só controlar a TV": o mesmo que a API concede a um convite sem lista (a TV inteira, menos editar atalhos). */
export const TV_CONTROL_ONLY: readonly string[] = [
  TV_MODULE,
  'tv:control',
  'tv:power',
  'tv:launch',
  'tv:history',
];

/** Modelo "só o Treino": o módulo e nada da TV. */
export const TRAINING_ONLY: readonly string[] = [TRAINING_MODULE];

/**
 * Modelo "acesso completo": todos os módulos e ações que a tela oferece, menos o Ar e o Aspirador, que se ligam um a um. É o
 * padrão do convite, para a conta nova usar o próprio PC, a TV, o Treino e as Compras sem depender de ninguém. O PC é sempre
 * o que a própria pessoa conectou.
 */
export const COMPLETE_ACCESS: readonly string[] = OFFERED.filter(
  (permission) => !ONE_BY_ONE.includes(permission),
);

/** Os modelos prontos do seletor; `custom` é "o que não bate com nenhum modelo". */
export type PermissionModel = 'complete' | 'tv-control' | 'training' | 'custom';

function isKnown(permission: string): boolean {
  return CATALOG.includes(permission);
}

/**
 * Sem repetidas, as do catálogo na ordem dele e, depois, as que a tela não conhece. Estas últimas só existem se a API
 * ganhar uma permissão antes de a tela (a página instalada pode estar uma versão atrás): a tela as devolve como estão
 * em vez de, sem querer, tirá-las de quem já as tem.
 */
export function normalizePermissions(permissions: readonly string[]): readonly string[] {
  const wanted = new Set(permissions);
  return [
    ...CATALOG.filter((permission) => wanted.has(permission)),
    ...[...wanted].filter((permission) => !isKnown(permission)),
  ];
}

/** O que a tela conhece de uma lista (sem as permissões novas da API que ela ainda não sabe nomear). */
function known(permissions: readonly string[]): readonly string[] {
  return permissions.filter(isKnown);
}

/** Uma lista sem a permissão legada do histórico, que nenhuma tela mostra: serve para comparar com os modelos. */
function visible(permissions: readonly string[]): readonly string[] {
  return permissions.filter((permission) => permission !== LEGACY_HISTORY);
}

/**
 * Aplica o que a pessoa fez num interruptor, sempre sem recusar o toque: ligar qualquer ação da TV liga também "ver a
 * TV"; desligar "ver a TV" desliga todas as ações dela. Com o PC é igual: ver a tela ou trocar arquivos liga o controle do
 * PC, e desligar o controle desliga os dois. O resultado já sai normalizado.
 */
export function togglePermission(
  current: readonly string[],
  permission: string,
  on: boolean,
): readonly string[] {
  const next = new Set(current);
  if (on) {
    next.add(permission);
    if ((TV_ACTIONS as readonly string[]).includes(permission)) next.add(TV_MODULE);
    if (permission === PC_SCREEN || permission === PC_FILES) next.add(PC_MODULE);
  } else {
    next.delete(permission);
    if (permission === TV_MODULE) for (const action of TV_ACTIONS) next.delete(action);
    if (permission === PC_MODULE) {
      next.delete(PC_SCREEN);
      next.delete(PC_FILES);
    }
  }
  return normalizePermissions([...next]);
}

/** Mesma lista, sem olhar a ordem. */
export function samePermissions(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((permission) => right.has(permission));
}

/** Ao menos um módulo ligado: sem isso a pessoa não teria acesso a nada (e a API recusa a lista). */
export function hasModule(permissions: readonly string[]): boolean {
  return permissions.some((permission) => MODULES.includes(permission));
}

/**
 * Qual modelo pronto a lista é (só conta o que a tela conhece); `custom` se não for nenhum. O "acesso completo" vale com ou sem
 * o Ar e o Aspirador; nos outros modelos eles contam.
 */
export function modelOf(permissions: readonly string[]): PermissionModel {
  const list = visible(known(permissions));
  const withoutOneByOne = list.filter((permission) => !ONE_BY_ONE.includes(permission));
  if (samePermissions(withoutOneByOne, COMPLETE_ACCESS)) return 'complete';
  if (samePermissions(list, visible(TV_CONTROL_ONLY))) return 'tv-control';
  if (samePermissions(list, TRAINING_ONLY)) return 'training';
  return 'custom';
}

const MODEL_PERMISSIONS: Readonly<Record<Exclude<PermissionModel, 'custom'>, readonly string[]>> = {
  complete: COMPLETE_ACCESS,
  'tv-control': TV_CONTROL_ONLY,
  training: TRAINING_ONLY,
};

/**
 * Troca o que a tela conhece pelo modelo, mantendo o que ela não sabe nomear (ver `normalizePermissions`). O "acesso completo"
 * também mantém o Ar e o Aspirador como estão; os outros modelos os desligam.
 */
export function applyModel(
  current: readonly string[],
  model: Exclude<PermissionModel, 'custom'>,
): readonly string[] {
  const kept = current.filter(
    (permission) =>
      !isKnown(permission) || (model === 'complete' && ONE_BY_ONE.includes(permission)),
  );
  return normalizePermissions([...MODEL_PERMISSIONS[model], ...kept]);
}

/** Se quem edita pode liberar a permissão: o dono (`null`) tudo; quem administra pessoas, só o que também tem. */
export function mayGive(permission: string, allowed: readonly string[] | null): boolean {
  return allowed === null || allowed.includes(permission);
}

/** A lista só com o que quem edita pode liberar. */
export function giveable(
  permissions: readonly string[],
  allowed: readonly string[] | null,
): readonly string[] {
  return permissions.filter((permission) => mayGive(permission, allowed));
}

/** Se o modelo cabe inteiro no que quem edita pode liberar (a permissão legada do histórico não conta). */
export function modelFits(model: PermissionModel, allowed: readonly string[] | null): boolean {
  return (
    model === 'custom' ||
    visible(MODEL_PERMISSIONS[model]).every((permission) => mayGive(permission, allowed))
  );
}

/**
 * O resumo de uma linha do que a pessoa poderá fazer, com a MESMA tabela de frases do Perfil (`permissionLabels`).
 * Sem nenhum módulo ele diz isso, em vez de uma lista vazia.
 */
export function permissionSummary(permissions: readonly string[]): string {
  if (!hasModule(permissions)) return noModuleText();
  return permissionLabels(permissions).join(' · ');
}

/** O aviso de quando nada está ligado; aparece no lugar do resumo e é a razão de "Gerar convite" e "Salvar" ficarem apagados. */
export function noModuleText(): string {
  return $localize`:@@settings.people.no-module:Ligue ao menos um módulo. Para tirar todo o acesso, use Tirar o Acesso.`;
}

/** A frase de cada interruptor, em linguagem de gente (os rótulos curtos do resumo ficam em `permissionLabels`). */
export function permissionOptionLabel(permission: string): string {
  switch (permission) {
    case TV_MODULE:
      return $localize`:@@settings.people.option.tv-view:Ver a TV`;
    case 'tv:control':
      return $localize`:@@settings.people.option.tv-control:Usar o controle e o teclado`;
    case 'tv:power':
      return $localize`:@@settings.people.option.tv-power:Desligar a TV`;
    case 'tv:launch':
      return $localize`:@@settings.people.option.tv-launch:Abrir apps e atualizar a lista`;
    case 'tv:edit-shortcuts':
      return $localize`:@@settings.people.option.tv-edit:Editar e reordenar atalhos`;
    case TRAINING_MODULE:
      return $localize`:@@settings.people.option.training:Usar o Treino`;
    case SHOPPING_MODULE:
      return $localize`:@@settings.people.option.shopping:Usar as Compras`;
    case PC_MODULE:
      return $localize`:@@settings.people.option.pc:Controlar o PC`;
    case PC_SCREEN:
      return $localize`:@@settings.people.option.pc-screen:Ver a tela do PC`;
    case PC_FILES:
      return $localize`:@@settings.people.option.pc-files:Trocar arquivos com o PC`;
    case CLIMATE_MODULE:
      return $localize`:@@settings.people.option.climate:Usar o Ar`;
    case VACUUM_MODULE:
      return $localize`:@@settings.people.option.vacuum:Usar o Aspirador`;
    default:
      return permission;
  }
}

/** O nome de cada modelo pronto nos botões do seletor. */
export function modelLabel(model: PermissionModel): string {
  switch (model) {
    case 'complete':
      return $localize`:@@settings.people.model.complete:Acesso completo`;
    case 'tv-control':
      return $localize`:@@settings.people.model.tv-control:Só controlar a TV`;
    case 'training':
      return $localize`:@@settings.people.model.training:Só o Treino`;
    default:
      return $localize`:@@settings.people.model.custom:Personalizado`;
  }
}
