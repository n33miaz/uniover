import { HttpErrorResponse } from '@angular/common/http';
import { TV_JOINED_PROBLEM } from '../../../core/api/tv-join';
import { isServerReturning, isUnanswered, problemOf } from '../../../core/auth/api-problem';
import type { FailureHelpEnd, FailureHelpKind } from '../../../shared/ui/help-sheet/failure-help';

export type TvFailureKind =
  | 'network'
  | 'session'
  | 'forbidden'
  | 'agent-offline'
  | 'agent-reconnecting'
  | 'agent-outdated'
  | 'not-configured'
  | 'timeout'
  | 'command-failed'
  | 'adb-permission'
  | 'adb-device-changed'
  | 'rate-limited'
  | 'cleanup-busy'
  | 'schedule-changed'
  | 'shortcut-disabled'
  | 'unsupported'
  | 'not-found'
  | 'joined'
  | 'invalid'
  | 'refused'
  | 'unknown';

export interface TvFailure {
  readonly kind: TvFailureKind;
  /** Texto curto, pronto para a tela, em pt-BR. */
  readonly message: string;
  readonly retryAfterSeconds: number | null;
  /** A causa na lista fechada da folha de ajuda: é ela que escolhe o título e o "como resolver". */
  readonly help: FailureHelpKind;
  /** O código com que o agente recusou o comando, quando há: é ele que diferencia as recusas, nunca a mensagem. */
  readonly code?: string;
  /** What ends the failure by itself: the sheet that tells it leaves then. */
  readonly until?: FailureHelpEnd;
}

/** The `type` (suffix) of the 503 that say something about the PC; any other comes from a server that is still starting. */
const PC_UNAVAILABLE_KINDS: ReadonlySet<string> = new Set([
  'agent-offline',
  'agent-not-configured',
  'agent-reconnecting',
]);

/** O texto foi enviado e só faltou a TV confirmar: quem não anuncia o teclado aberto responde assim sempre. */
export const TEXT_UNCONFIRMED_CODE = 'text_unconfirmed';
/** Não há campo de texto aberto na TV. */
export const TEXT_FIELD_CLOSED_CODE = 'text_field_closed';

/** O código do agente (ex.: `tv_unreachable`) vem numa extensão do problema que o leitor comum do app descarta. */
function agentErrorOf(error: unknown): string | null {
  if (error instanceof HttpErrorResponse && error.error && typeof error.error === 'object') {
    const code = (error.error as { agentError?: unknown }).agentError;
    return typeof code === 'string' && code.length > 0 ? code : null;
  }
  return null;
}

export const PERMISSION_NEEDED_CODE = 'tv_permission_needed';
/** The TV did not answer and its address is on no network of the PC. */
const OTHER_NETWORK_CODE = 'tv_other_network';
/** The TV answers and does not take this PC: a matter of permission, never of network. */
const NOT_ALLOWED_CODES: ReadonlySet<string> = new Set([PERMISSION_NEEDED_CODE, 'tv_not_paired']);
/** `tv_unreachable` comes from the PC; the other is the one this page gives to what the phone answers. */
const UNREACHABLE_CODES: ReadonlySet<string> = new Set(['tv_unreachable', 'TV_UNREACHABLE']);

/** O agente recusou o comando porque a TV Samsung esqueceu o UniOver e ninguém escolheu "Permitir" nela ainda. */
export function isPermissionNeeded(error: unknown): boolean {
  return agentErrorOf(error) === PERMISSION_NEEDED_CODE;
}

/** Tecla recebida tarde: a pessoa já seguiu adiante, então não vira aviso na tela. */
export function isExpiredInput(error: unknown): boolean {
  return agentErrorOf(error) === 'expired';
}

/** O PC caiu há pouco e ainda conta como conectado: a API marca o problema com `reconnecting`. */
function isReconnecting(error: unknown): boolean {
  return (
    error instanceof HttpErrorResponse &&
    !!error.error &&
    typeof error.error === 'object' &&
    (error.error as { reconnecting?: unknown }).reconnecting === true
  );
}

/**
 * O PC está conectado, mas não responde (o laço dele parou): a API recusa na hora, sem enviar, e marca o problema com
 * `stalled` (junto com `reconnecting`, que é o que a versão anterior do app lê).
 */
function isStalled(error: unknown): boolean {
  return (
    error instanceof HttpErrorResponse &&
    !!error.error &&
    typeof error.error === 'object' &&
    (error.error as { stalled?: unknown }).stalled === true
  );
}

/** Códigos do canal ADB do agente: a TV não atendeu pelo ADB (desligada, fora da rede ou sem responder a tempo). */
const ADB_UNREACHABLE_CODES = new Set(['adb_unreachable', 'adb_unavailable', 'adb_timeout']);

/**
 * Códigos do desligamento com leitura (o agente devolve em minúsculas). Só valem nesse pedido: `offline` e `failed` são
 * palavras comuns demais para valerem em qualquer comando.
 */
function powerOffFailedMessage(code: string | null): string | null {
  switch (code) {
    case 'power_off_unsafe':
      return $localize`:@@tv.error.power-off-unsafe:Atualize a TV antes de desligar.`;
    case 'uncertain':
      return $localize`:@@tv.error.power-off-uncertain:Veja se a TV desligou.`;
    case 'offline':
      return $localize`:@@tv.error.power-off-offline:A TV não respondeu. Talvez já esteja desligada.`;
    case 'failed':
      return $localize`:@@tv.error.power-off-failed:Não deu para desligar a TV.`;
    default:
      return null;
  }
}

/** Texto curto da falta de permissão do ADB (causa apenas); a folha de ajuda adiciona a instrução do botão quando há retry. */
export function adbPermissionMessage(): string {
  return $localize`:@@tv.error.adb-unauthorized:A TV ainda não liberou o app.`;
}

/** O pedido da pessoa voltou recusado, mas a TV não mostrou o aviso: nada a aceitar. */
export function adbNoPromptMessage(): string {
  return $localize`:@@tv.error.adb-no-prompt:A TV não mostrou o aviso. Tente de novo.`;
}

/** Outro aparelho está no endereço onde a TV estava (o agente se recusa a falar com ele). */
export function adbDeviceChangedMessage(): string {
  return $localize`:@@tv.error.adb-device-changed:Outro aparelho respondeu no lugar da TV.`;
}

/** A tecla de digitação que a TV recusou, sem ADB para digitar por outro caminho. */
export const TEXT_KEY_UNSUPPORTED_CODE = 'text_key_unsupported';
/** The new program of the PC is taking over and refused the command before the TV: nothing was sent. */
const AGENT_STARTING_CODE = 'agent_starting';
/** The `type` (suffix) of the 409 of a PC whose program is older than what was asked. The TV has no part in it. */
const AGENT_OUTDATED_KINDS: ReadonlySet<string> = new Set([
  'adb-rebind-unsupported',
  'inputs-unsupported',
]);

/** The program of the PC is older than what was asked. */
export function agentOutdatedMessage(): string {
  return $localize`:@@pc.error.key-unsupported:Este computador precisa de uma atualização para fazer isso.`;
}

/** The TV itself lacks the function only on this exact code; other `*_unsupported` codes refuse something else. */
export const TV_UNSUPPORTED_CODE = 'unsupported';

/** O texto do comando que a TV recusou e a causa dele na folha de ajuda (a TV fora do ar pede outro conselho). */
function commandFailedMessage(
  code: string | null,
  context?: TvFailureContext,
): { message: string; help: FailureHelpKind } {
  const powerOff = context === 'power-off' ? powerOffFailedMessage(code) : null;
  if (powerOff) {
    return { message: powerOff, help: code === 'offline' ? 'tv-off' : 'unknown' };
  }
  if (code !== null && UNREACHABLE_CODES.has(code)) {
    return {
      message: $localize`:@@tv.error.tv-unreachable:A TV não respondeu. Veja se está ligada.`,
      help: 'tv-off',
    };
  }
  if (code === OTHER_NETWORK_CODE) {
    return {
      message: $localize`:@@tv.error.other-network:A TV está em outra rede, diferente da do PC.`,
      help: 'tv-off',
    };
  }
  if (code !== null && NOT_ALLOWED_CODES.has(code)) {
    return {
      message: $localize`:@@tv.error.not-allowed:A TV ainda não permitiu este PC.`,
      help: 'unknown',
    };
  }
  if (code !== null && ADB_UNREACHABLE_CODES.has(code)) {
    return {
      message: $localize`:@@tv.error.adb-unreachable:A TV não respondeu. Veja se está ligada.`,
      help: 'tv-off',
    };
  }
  if (code === 'adb_idle') {
    return {
      message: $localize`:@@tv.error.adb-idle:A TV estava em descanso. Toque de novo.`,
      help: 'timeout',
    };
  }
  if (code === 'adb_identity') {
    return {
      message: $localize`:@@tv.error.adb-identity:Não deu para achar a TV.`,
      help: 'unknown',
    };
  }
  if (code === 'cleanup_report_missing') {
    return {
      message: $localize`:@@tv.error.cleanup-report-missing:Não deu para confirmar a limpeza. Confira a TV.`,
      help: 'unknown',
    };
  }
  if (code === TEXT_KEY_UNSUPPORTED_CODE) {
    return {
      message: $localize`:@@tv.error.text-key-unsupported:A TV não aceita essa tecla. Use o teclado do controle da TV.`,
      help: 'unknown',
    };
  }
  if (code === TEXT_FIELD_CLOSED_CODE) {
    return {
      message: $localize`:@@tv.error.text-field-closed:Abra um campo de texto na TV e digite de novo.`,
      help: 'unknown',
    };
  }
  if (code === TEXT_UNCONFIRMED_CODE) {
    return {
      message: $localize`:@@tv.error.text-unconfirmed:A TV não confirmou o texto. Alguns apps, como a Netflix, só aceitam o controle.`,
      help: 'unknown',
    };
  }
  if (code === TV_UNSUPPORTED_CODE) {
    return {
      message: $localize`:@@tv.error.unsupported:Esta TV não oferece essa função pelo app.`,
      help: 'unknown',
    };
  }
  // O código do agente não vai para a tela: ele não diz nada à pessoa (fica na telemetria).
  return {
    message: $localize`:@@tv.error.command-failed:A TV não fez isso. Tente de novo.`,
    help: 'unknown',
  };
}

/**
 * A conta não tem a permissão do que foi pedido. A tela já não oferece o que a pessoa não pode, então isto só chega
 * quando o administrador tirou a permissão há pouco (a tela ainda não soube) ou por um atalho antigo.
 */
export function forbiddenMessage(): string {
  return $localize`:@@tv.error.forbidden:Você não pode fazer isso.`;
}

/**
 * O que se estava fazendo: a limpeza leva até ~25 s, e o desligamento com leitura espera a TV confirmar, então "tempo
 * esgotado" não quer dizer "não aconteceu". `power-on-parked`: turning on a TV whose PC is on another one.
 */
export type TvFailureContext = 'cleanup' | 'power-off' | 'power-on-parked';

/** Traduz a falha de uma chamada do controle na mensagem da tela; nenhuma delas é repetida sozinha. */
export function describeFailure(error: unknown, context?: TvFailureContext): TvFailure {
  const problem = problemOf(error);
  if (!problem) {
    return {
      kind: 'unknown',
      message: $localize`:@@tv.error.unknown:Não foi possível falar com a TV agora.`,
      retryAfterSeconds: null,
      help: 'unknown',
    };
  }

  const make = (
    kind: TvFailureKind,
    message: string,
    retry: number | null,
    help: FailureHelpKind,
  ): TvFailure => ({
    kind,
    message,
    retryAfterSeconds: retry,
    help,
  });

  const startingServer =
    problem.status === 503 &&
    !PC_UNAVAILABLE_KINDS.has(problem.kind) &&
    !isReconnecting(error) &&
    !isStalled(error);
  if (isServerReturning(error, startingServer)) {
    // The kind of no answer, so what waits for the server goes on waiting; only the advice is another.
    return make(
      'network',
      $localize`:@@tv.reason.app-starting:O UniOver está iniciando. Tente de novo em instantes.`,
      null,
      'server-returning',
    );
  }

  if (isUnanswered(error)) {
    return make(
      'network',
      $localize`:@@tv.error.network:Sem conexão com o servidor.`,
      null,
      'network',
    );
  }

  switch (problem.status) {
    case 400:
      return make(
        'invalid',
        $localize`:@@tv.error.invalid:A TV não aceitou. Tente de novo.`,
        null,
        'unavailable',
      );
    case 401:
      return make(
        'session',
        $localize`:@@tv.error.session:Sua sessão acabou. Entre de novo.`,
        null,
        'session',
      );
    case 403:
      return make('forbidden', forbiddenMessage(), null, 'forbidden');
    case 404:
      if (problem.kind === TV_JOINED_PROBLEM) {
        return make(
          'joined',
          $localize`:@@tv.error.joined:Esta TV agora é a mesma de um computador. Escolha a TV na lista.`,
          null,
          'stale',
        );
      }
      return make(
        'not-found',
        $localize`:@@tv.error.not-found:Este atalho não existe mais. Atualize a lista.`,
        null,
        'stale',
      );
    case 409:
      if (problem.kind === 'settings-unsupported') {
        return make(
          'unsupported',
          $localize`:@@tv.error.settings-unsupported:Esta TV não abre essa tela pelo app.`,
          null,
          'unavailable',
        );
      }
      if (problem.kind === 'power-schedule-changed') {
        return make(
          'schedule-changed',
          $localize`:@@tv.error.schedule-changed:O agendamento mudou. Confira e tente de novo.`,
          null,
          'unknown',
        );
      }
      if (problem.kind === 'cleanup-in-progress') {
        return make(
          'cleanup-busy',
          $localize`:@@tv.error.cleanup-busy:A limpeza já está em andamento.`,
          null,
          'busy',
        );
      }
      if (problem.kind === 'shortcut-disabled') {
        return make(
          'shortcut-disabled',
          $localize`:@@tv.error.shortcut-disabled:Este app não está mais instalado na TV. Atualize a lista.`,
          null,
          'stale',
        );
      }
      if (AGENT_OUTDATED_KINDS.has(problem.kind)) {
        return make('agent-outdated', agentOutdatedMessage(), null, 'unknown');
      }
      // A kind this version does not know: the reason of another refusal would be a wrong one.
      return make('refused', $localize`:@@help.unknown.message:Não deu certo.`, null, 'unknown');
    case 422:
      // The PC that left the TV is too old to turn it on by name, or is no longer hers.
      if (context !== 'power-on-parked') break;
      return make(
        'agent-outdated',
        $localize`:@@tv.error.power-on-parked:O PC desta TV não consegue ligá-la agora. Atualize o UniOver no PC ou ligue a TV pelo controle dela.`,
        null,
        'unknown',
      );
    case 429: {
      const seconds = problem.retryAfterSeconds;
      return make(
        'rate-limited',
        $localize`:@@tv.error.rate-limited:Toques demais. Espere um pouco.`,
        seconds,
        'rate-limited',
      );
    }
    case 502: {
      const code = agentErrorOf(error);
      // Falta a permissão do ADB na TV: a tela abre a folha que a pede (e não só um erro).
      if (code === 'adb_unauthorized')
        return make('adb-permission', adbPermissionMessage(), null, 'unknown');
      if (code === 'adb_device_changed') {
        return make('adb-device-changed', adbDeviceChangedMessage(), null, 'unknown');
      }
      if (code === AGENT_STARTING_CODE) {
        return {
          ...make(
            'agent-reconnecting',
            $localize`:@@tv.error.agent-starting:O PC está iniciando. Tente de novo em instantes.`,
            null,
            'timeout',
          ),
          code,
        };
      }
      const failed = commandFailedMessage(code, context);
      return {
        ...make('command-failed', failed.message, null, failed.help),
        ...(code === null ? {} : { code }),
      };
    }
    case 503:
      return problem.kind === 'agent-not-configured'
        ? make(
            'not-configured',
            $localize`:@@tv.error.not-configured:Nenhum computador foi configurado para controlar a TV.`,
            null,
            'pc-off',
          )
        : isStalled(error)
          ? make(
              'agent-reconnecting',
              $localize`:@@tv.error.agent-stalled:O PC não respondeu.`,
              null,
              'timeout',
            )
          : isReconnecting(error)
            ? {
                ...make(
                  'agent-reconnecting',
                  $localize`:@@tv.error.agent-reconnecting:O PC está reconectando.`,
                  null,
                  'timeout',
                ),
                until: 'pc-back',
              }
            : make(
                'agent-offline',
                $localize`:@@tv.error.agent-offline:O PC está desligado ou sem internet.`,
                null,
                'pc-off',
              );
    case 504:
      return make(
        'timeout',
        context === 'cleanup'
          ? $localize`:@@tv.error.cleanup-timeout:A limpeza demorou. Confira a TV.`
          : context === 'power-off'
            ? $localize`:@@tv.error.power-off-timeout:O desligamento demorou. Veja se a TV desligou.`
            : $localize`:@@tv.error.timeout:A TV não respondeu a tempo.`,
        null,
        'timeout',
      );
  }
  return make(
    'unknown',
    $localize`:@@tv.error.unknown:Não foi possível falar com a TV agora.`,
    null,
    'unknown',
  );
}
