/** De quanto em quanto tempo se confere o estado enquanto o aviso está na TV, e por quanto tempo no máximo. */
export const ADB_WAIT_POLL_MS = 3000;
/** O agente espera o aceite por 90 s: a espera aqui passa um pouco disso, para o fim vir dele e não do relógio. */
export const ADB_WAIT_MS = 100_000;
/** Do toque até o aviso estar na TV, qualquer que seja o passo parado (aval, servidor, PC, TV). Depois dele vale `ADB_WAIT_MS`. */
export const ADB_ASK_MS = 45_000;
/** Uma leitura do estado que não volta neste tempo conta como falha: a próxima confere de novo. */
export const ADB_READ_MS = 5000;
/** O agente larga em até este tempo o aviso de um pedido cortado (ir para o fundo, sair da tela): o seguinte espera por isso. */
export const ADB_LET_GO_MS = 4000;
/** Depois de um pedido recusado: quantas vezes, e de quanto em quanto, se confere se o aviso chegou à TV (`pending`). */
export const ADB_CONFIRM_POLL_MS = 1200;
export const ADB_CONFIRM_TRIES = 3;
/** O único motivo do agente que abre a folha sozinha: a TV recusou uma chave que já tinha aceitado. */
export const ADB_FORGOT_REASON = 'tv_forgot';
/** O motivo do agente quando a TV guarda uma recusa e nem mostra o aviso. */
export const ADB_REFUSED_REASON = 'tv_refused';

/** Em que ponto a folha "Liberar na TV" está. */
export type AdbSheetPhase =
  | 'intro'
  | 'asking'
  | 'noanswer'
  | 'unreachable'
  | 'expired'
  | 'failed'
  | 'outdated'
  | 'noprompt'
  | 'refused'
  | 'notfound'
  | 'confirmsame';

/** What each refusal of the phone's request says; any other is `failed`. */
export const PHONE_PHASES: ReadonlyMap<string, AdbSheetPhase> = new Map([
  ['adb_unauthorized', 'expired'],
  ['cancelled', 'expired'],
  ['hidden', 'expired'],
  ['adb_unreachable', 'noprompt'],
  ['unreachable', 'unreachable'],
  ['no_network', 'unreachable'],
]);
