import type { VacuumWay } from './vacuum-types';

/** The code the app rejected with; anything else is a plain failure. Only the code goes on: never what was asked. */
export function vacuumErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'failed';
}

const OTHER = $localize`:@@vacuum.fail.other:Não deu certo. Tente de novo.`;

/** What to do about each code of the app of this phone, in one sentence. */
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

/** The same by a PC of the account. The PC is named only when the cause is there; the network of this phone never is. */
const PC_SENTENCES: Readonly<Record<string, string>> = {
  agent_offline: $localize`:@@vacuum.fail.pc.offline:O PC está desligado. Ligue o PC e tente de novo.`,
  agent_outdated: $localize`:@@vacuum.fail.pc.outdated:Atualize o UniOver no PC.`,
  agent_stalled: $localize`:@@vacuum.fail.pc.stalled:O PC está lento e não respondeu. Tente de novo em instantes.`,
  agent_timeout: $localize`:@@vacuum.fail.pc.timeout:O PC não respondeu a tempo. Tente de novo.`,
  agent_starting: $localize`:@@vacuum.fail.pc.starting:O UniOver está iniciando no PC. Tente de novo em instantes.`,
  agent_stopping: $localize`:@@vacuum.fail.pc.stopping:O UniOver está fechando no PC. Tente de novo em instantes.`,
  no_pc: $localize`:@@vacuum.fail.pc.none:Nenhum PC tem a chave deste robô. Entregue a chave pelo app do celular.`,
  no_server: $localize`:@@vacuum.fail.pc.server:O servidor não respondeu. Confira a internet e tente de novo.`,
  forbidden: $localize`:@@vacuum.fail.pc.forbidden:Sua conta não pode usar o Aspirador. Peça ao dono da conta para liberar.`,
  unknown_robot: $localize`:@@vacuum.fail.pc.unknown:Este robô saiu do PC. Entregue a chave de novo pelo app do celular.`,
  not_paired: $localize`:@@vacuum.fail.pc.key:A chave do robô mudou. Entregue de novo pelo app do celular.`,
  not_known: $localize`:@@vacuum.fail.pc.model:Este modelo ainda não funciona pelo PC. Use o app no celular.`,
  rate_limited: $localize`:@@vacuum.fail.pc.rate:Muitas tentativas seguidas. Espere um pouco e tente de novo.`,
  ended: $localize`:@@family.notice.over:Seu acesso acabou.`,
  unreachable: SENTENCES['unreachable'],
  uncertain: SENTENCES['uncertain'],
  busy: SENTENCES['busy'],
  invalid: SENTENCES['unsupported'],
};

/** To who received the robot: only its holder gives the key to a PC. */
const RECEIVED_SENTENCES: Readonly<Record<string, string>> = {
  no_pc: $localize`:@@vacuum.fail.received.none:Nenhum PC tem a chave deste robô. O dono do robô precisa entregar a chave de novo.`,
  unknown_robot: $localize`:@@vacuum.fail.received.unknown:Este robô saiu do PC. O dono do robô precisa entregar a chave de novo.`,
  not_paired: $localize`:@@vacuum.fail.received.key:A chave do robô mudou. O dono do robô precisa entregar de novo.`,
};

/** `received`: a robot of the family, which is only reached by a PC. */
export function failureText(code: string, way: VacuumWay = 'phone', received = false): string {
  const own = (way === 'pc' ? PC_SENTENCES : SENTENCES)[code] ?? OTHER;
  return (received && RECEIVED_SENTENCES[code]) || own;
}

/** The same for a search, which has other reasons to wait. */
export function searchFailureText(code: string): string {
  return code === 'busy' || code === 'rate_limited'
    ? $localize`:@@vacuum.fail.search-busy:Outra busca está terminando. Espere alguns segundos e procure de novo.`
    : failureText(code);
}

/** The codes after which what the page shows of the robot is no longer true. */
const LOST = ['unreachable', 'no_network', 'permission', 'not_paired', 'unknown_unit', 'not_known'];
/** By a PC: nobody reaches the robot now, so what it does meanwhile is unknown. */
const LOST_BY_PC = [
  'agent_offline',
  'agent_outdated',
  'agent_stalled',
  'agent_timeout',
  'agent_starting',
  'agent_stopping',
  'no_pc',
  'no_server',
  'forbidden',
  'unknown_robot',
  'ended',
  'unreachable',
  'not_paired',
  'not_known',
];

export const isLost = (code: string, way: VacuumWay = 'phone') =>
  (way === 'pc' ? LOST_BY_PC : LOST).includes(code);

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

/** By a PC there is nothing to look for from here: the way out is to read again. */
function blankByPc(code: string, received: boolean): VacuumBlank {
  const blank = { ...blankOf('failed'), text: failureText(code, 'pc', received) };
  if (code === 'unreachable')
    return {
      ...blank,
      title: blankOf(code).title,
      text: $localize`:@@vacuum.blank.pc.offline-text:Veja se ele está ligado e no Wi-Fi da casa.`,
    };
  if (code === 'not_paired')
    return {
      ...blank,
      title: blankOf(code).title,
      text: received
        ? $localize`:@@vacuum.blank.received.key-text:O dono do robô precisa entregar a chave de novo.`
        : $localize`:@@vacuum.blank.pc.key-text:Entregue a chave de novo pelo app do celular.`,
    };
  return blank;
}

export function blankOf(code: string, way: VacuumWay = 'phone', received = false): VacuumBlank {
  if (way === 'pc') return blankByPc(code, received);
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
