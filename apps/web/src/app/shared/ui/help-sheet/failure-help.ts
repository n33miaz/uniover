/**
 * As falhas que ganham a folha de ajuda (`HelpSheet`): uma lista fechada e curta, com o que aconteceu e o que a pessoa
 * pode fazer. Cada módulo traduz os próprios códigos para uma destas (`tvHelpKind`) em vez de inventar texto novo a
 * cada erro: assim a mesma causa recebe o mesmo conselho em qualquer tela.
 *
 * `detail` (o texto específico da falha) substitui a frase padrão quando o módulo sabe mais; o título e o "como
 * resolver" continuam vindo daqui.
 */
export type FailureHelpKind =
  | 'network'
  | 'server-returning'
  | 'session'
  | 'forbidden'
  | 'pc-off'
  | 'tv-off'
  | 'timeout'
  | 'rate-limited'
  | 'stale'
  | 'busy'
  | 'unavailable'
  | 'unknown';

/** What ends a failure by itself: its sheet leaves when that happens (`FailureHelpService.ended`). */
export type FailureHelpEnd = 'pc-back';

export interface FailureHelp {
  /** Título em Title Case, em uma linha (ver DESIGN.md, seção 2). */
  readonly title: string;
  /** O que aconteceu, em uma frase. */
  readonly message: string;
  /** O que a pessoa pode fazer a seguir. */
  readonly fix: string;
}

/** O texto de cada causa conhecida. O "como resolver" não cita o botão "Tentar de Novo": ele só existe quando a ação pode ser repetida. Título em Title Case; frase e passo em caixa de frase. */
export const FAILURE_HELP: Readonly<Record<FailureHelpKind, FailureHelp>> = {
  network: {
    title: $localize`:@@help.network.title:Sem Internet`,
    message: $localize`:@@help.network.message:O celular não está conseguindo falar com o servidor.`,
    fix: $localize`:@@help.network.fix:Confira a internet do celular.`,
  },
  'server-returning': {
    title: $localize`:@@help.timeout.title:Sem Resposta`,
    message: $localize`:@@tv.reason.app-starting:O UniOver está iniciando. Tente de novo em instantes.`,
    fix: $localize`:@@help.timeout.fix:Espere alguns segundos.`,
  },
  session: {
    title: $localize`:@@help.session.title:Sessão Expirada`,
    message: $localize`:@@help.session.message:Sua sessão acabou.`,
    fix: $localize`:@@help.session.fix:Entre de novo para continuar.`,
  },
  forbidden: {
    title: $localize`:@@help.forbidden.title:Sem Permissão`,
    message: $localize`:@@help.forbidden.message:Sua conta não pode fazer isso.`,
    fix: $localize`:@@help.forbidden.fix:Peça ao dono da conta para liberar esta permissão.`,
  },
  'pc-off': {
    title: $localize`:@@help.pc-off.title:PC Desligado`,
    message: $localize`:@@help.pc-off.message:O PC está desligado ou sem internet.`,
    fix: $localize`:@@help.pc-off.fix:Ligue o PC e espere ele conectar.`,
  },
  'tv-off': {
    title: $localize`:@@help.tv-off.title:TV Fora do Ar`,
    message: $localize`:@@help.tv-off.message:A TV não respondeu.`,
    fix: $localize`:@@help.tv-off.fix:Confira se a TV está ligada e na mesma rede do PC.`,
  },
  timeout: {
    title: $localize`:@@help.timeout.title:Sem Resposta`,
    message: $localize`:@@help.timeout.message:A TV ou o PC não respondeu a tempo.`,
    fix: $localize`:@@help.timeout.fix:Espere alguns segundos.`,
  },
  'rate-limited': {
    title: $localize`:@@help.rate-limited.title:Toques Demais`,
    message: $localize`:@@help.rate-limited.message:Foram toques demais em pouco tempo.`,
    fix: $localize`:@@help.rate-limited.fix:Espere um pouco antes de pedir de novo.`,
  },
  stale: {
    title: $localize`:@@help.stale.title:Lista Desatualizada`,
    message: $localize`:@@help.stale.message:Este atalho mudou.`,
    fix: $localize`:@@help.stale.fix:Atualize a lista de atalhos.`,
  },
  busy: {
    title: $localize`:@@help.busy.title:Em Andamento`,
    message: $localize`:@@help.busy.message:Outra ação ainda está em andamento.`,
    fix: $localize`:@@help.busy.fix:Espere ela terminar.`,
  },
  unavailable: {
    title: $localize`:@@help.unavailable.title:Não Disponível`,
    message: $localize`:@@help.unavailable.message:A TV não aceitou isso.`,
    fix: $localize`:@@help.unavailable.fix:Escolha outra opção.`,
  },
  unknown: {
    title: $localize`:@@help.unknown.title:Não Deu Certo`,
    message: $localize`:@@help.unknown.message:Não deu certo.`,
    fix: $localize`:@@help.unknown.fix:Tente de novo daqui a pouco.`,
  },
};

/** A folha de ajuda de uma causa; `detail` troca a frase padrão pelo texto exato da falha. */
export function failureHelpFor(kind: FailureHelpKind, detail?: string | null): FailureHelp {
  const help = FAILURE_HELP[kind];
  return detail ? { ...help, message: detail } : help;
}
