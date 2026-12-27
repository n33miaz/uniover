/** The code the app rejected with; anything else is a plain failure. Only the code goes on: never what was asked. */
export function vacuumErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'failed';
}

const OTHER = $localize`:@@vacuum.fail.other:Não deu certo. Tente de novo.`;

/** What to do about each code, in one sentence. */
const SENTENCES: Readonly<Record<string, string>> = {
  permission: $localize`:@@vacuum.fail.permission:Permita o acesso aos aparelhos por perto nas configurações do Android e tente de novo.`,
  no_network: $localize`:@@vacuum.fail.network:Conecte o celular ao Wi-Fi da casa e tente de novo.`,
  unreachable: $localize`:@@vacuum.fail.unreachable:O robô não respondeu. Veja se ele está ligado e no Wi-Fi da casa.`,
  uncertain: $localize`:@@vacuum.fail.uncertain:O robô não confirmou o pedido.`,
  busy: $localize`:@@vacuum.fail.busy:O robô ainda está com outro pedido. Espere um pouco e tente de novo.`,
  rate_limited: $localize`:@@vacuum.fail.rate:Muitas tentativas seguidas. Espere 10 minutos e tente de novo.`,
  unsupported: $localize`:@@vacuum.fail.unsupported:O robô não aceita esse pedido.`,
  not_known: $localize`:@@vacuum.fail.not-known:O app ainda não funciona com este modelo.`,
  not_found: $localize`:@@vacuum.fail.not-found:A busca ficou antiga. Procure o robô de novo.`,
  not_paired: $localize`:@@vacuum.fail.not-paired:O robô não aceitou a chave. Se ele foi pareado de novo, pegue a chave nova.`,
  invalid: $localize`:@@vacuum.fail.invalid:Confira se copiou tudo e tente de novo.`,
  project_refused: $localize`:@@vacuum.fail.project:A Tuya recusou o projeto. Copie de novo o Access ID e o Access Secret.`,
  wrong_region: $localize`:@@vacuum.fail.region:O projeto é de outra região. Escolha a região que aparece nele.`,
  not_linked: $localize`:@@vacuum.fail.not-linked:O robô não está neste projeto. Vincule a conta do Tuya Smart ou Smart Life a ele.`,
  project_ended: $localize`:@@vacuum.fail.ended:O prazo do projeto acabou. Renove no site da Tuya e tente de novo.`,
  offline: $localize`:@@vacuum.fail.offline:A Tuya não respondeu. Confira a internet do celular e tente de novo.`,
};

export function failureText(code: string): string {
  return SENTENCES[code] ?? OTHER;
}

/** The same for a search, which has other reasons to wait. */
export function searchFailureText(code: string): string {
  return code === 'busy' || code === 'rate_limited'
    ? $localize`:@@vacuum.fail.search-busy:Outra busca está terminando. Espere alguns segundos e procure de novo.`
    : failureText(code);
}

/** The codes after which what the page shows of the robot is no longer true. */
const LOST = ['unreachable', 'no_network', 'permission', 'not_paired', 'unknown_unit', 'not_known'];

export const isLost = (code: string) => LOST.includes(code);

/** What the page says in the place of the control, and the way out of it. */
export interface VacuumBlank {
  readonly title: string;
  readonly text: string;
  /** Read again, or look for the robot. */
  readonly way: 'read' | 'search';
  readonly action: string;
}

const AGAIN = $localize`:@@vacuum.retry:Tentar de Novo`;
export const SEARCH = $localize`:@@vacuum.search:Procurar Robô`;

export function blankOf(code: string): VacuumBlank {
  switch (code) {
    case 'unreachable':
      return {
        title: $localize`:@@vacuum.blank.offline:Robô sem Conexão`,
        text: $localize`:@@vacuum.blank.offline-text:Veja se ele está ligado e se o celular está no Wi-Fi da casa.`,
        way: 'read',
        action: AGAIN,
      };
    case 'no_network':
      return {
        title: $localize`:@@vacuum.blank.network:Celular sem Wi-Fi`,
        text: $localize`:@@vacuum.blank.network-text:O robô só obedece com o celular no Wi-Fi da casa.`,
        way: 'read',
        action: AGAIN,
      };
    case 'permission':
      return {
        title: $localize`:@@vacuum.blank.permission:Falta uma Permissão`,
        text: $localize`:@@vacuum.blank.permission-text:O Android vai pedir para o app falar com os aparelhos da casa.`,
        way: 'search',
        action: SEARCH,
      };
    case 'not_paired':
      return {
        title: $localize`:@@vacuum.blank.key:A Chave Mudou`,
        text: $localize`:@@vacuum.blank.key-text:Isso acontece quando o robô é pareado de novo.`,
        way: 'search',
        action: $localize`:@@vacuum.blank.connect:Conectar de Novo`,
      };
    default:
      return {
        title: $localize`:@@vacuum.blank.other:Robô Indisponível`,
        text: failureText(code),
        way: 'read',
        action: AGAIN,
      };
  }
}
