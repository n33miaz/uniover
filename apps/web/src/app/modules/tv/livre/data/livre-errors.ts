import { HttpErrorResponse } from '@angular/common/http';
import { problemOf } from '../../../../core/auth/api-problem';
import { describeFailure } from '../../data/tv-errors';

/**
 * `type` (último trecho) do 409 com que a API recusa o TV Livre: o agente do PC é anterior a ele ou, com o código
 * `unsupported` do próprio agente, a TV não é compatível.
 */
export const UNSUPPORTED_PROBLEM = 'tv-livre-unsupported';

/** `type` do 409 com que a API recusa o Modo Dormir de um convidado quando falta o TV Livre na TV: instalar é do dono. */
export const OWNER_REQUIRED_PROBLEM = 'tv-livre-owner-required';

/**
 * `type` do 409 com que a API recusa o Modo Dormir de um convidado quando o agente do PC é anterior ao dormir sem
 * instalação: o dono precisa atualizá-lo.
 */
export const SLEEP_AGENT_UPDATE_REQUIRED_PROBLEM = 'tv-livre-sleep-agent-update-required';

/** Os códigos estáveis de falha que o agente devolve (`error.code`); os `adb_*` são tratados à parte, pelo prefixo. */
export const LIVRE_AGENT_CODES: readonly string[] = [
  'unsupported',
  'not_installed',
  'invalid_config',
  'photo_missing',
  'invalid_photo',
  'no_files_dir',
  'push_failed',
  'no_factory_launcher',
  'signature_mismatch',
  'install_failed',
  'launcher_not_running',
  'apk_unavailable',
  'apk_hash_mismatch',
  'apk_invalid',
  'set_home_failed',
  'verify_failed',
  'disable_failed',
  'enable_failed',
  'uninstall_failed',
  'protected_package',
  'invalid_package',
  'sleep_failed',
  'unknown_action',
  'livre_failed',
  'factory_priority',
];

/** The ones only the phone returns: it brings the installation file itself. */
export const LIVRE_PHONE_CODES: readonly string[] = [
  'apk_download',
  'apk_signer_mismatch',
  'apk_older',
];

/** O que cada código do agente quer dizer, em uma frase curta; `null` para um código que a tela não conhece. */
export function livreCodeMessage(code: string): string | null {
  switch (code) {
    case 'unsupported':
      return $localize`:@@tv-livre.error.unsupported:Esta TV não é compatível com o TV Livre.`;
    case 'not_installed':
      return $localize`:@@tv-livre.error.not-installed:O TV Livre não está instalado na TV.`;
    case 'invalid_config':
      return $localize`:@@tv-livre.error.invalid-config:A TV recusou esta configuração.`;
    case 'photo_missing':
      return $localize`:@@tv-livre.error.photo-missing:A foto não chegou à TV. Escolha de novo.`;
    case 'invalid_photo':
      return $localize`:@@tv-livre.error.invalid-photo:A TV não aceitou esta foto.`;
    case 'no_files_dir':
      return $localize`:@@tv-livre.error.no-files-dir:A TV não tem a pasta do TV Livre. Instale de novo.`;
    case 'push_failed':
      return $localize`:@@tv-livre.error.push-failed:Não deu para enviar os arquivos à TV.`;
    case 'no_factory_launcher':
      return $localize`:@@tv-livre.error.no-factory-launcher:Não achei a tela inicial de fábrica da TV.`;
    case 'signature_mismatch':
      return $localize`:@@tv-livre.error.signature-mismatch:A versão instalada tem outra assinatura. Volte ao original e instale de novo.`;
    case 'install_failed':
      return $localize`:@@tv-livre.error.install-failed:A instalação não deu certo.`;
    case 'launcher_not_running':
      return $localize`:@@tv-livre.error.launcher-not-running:O TV Livre não abriu na TV.`;
    case 'apk_unavailable':
      return $localize`:@@tv-livre.error.apk-unavailable:O computador que controla a TV não tem o arquivo de instalação.`;
    case 'apk_hash_mismatch':
      return $localize`:@@tv-livre.error.apk-hash-mismatch:O arquivo de instalação não confere.`;
    case 'apk_invalid':
      return $localize`:@@tv-livre.error.apk-invalid:O arquivo de instalação é inválido.`;
    case 'set_home_failed':
      return $localize`:@@tv-livre.error.set-home-failed:Não deu para usar como tela inicial.`;
    case 'verify_failed':
      return $localize`:@@tv-livre.error.verify-failed:Não deu para confirmar a mudança na TV.`;
    case 'disable_failed':
      return $localize`:@@tv-livre.error.disable-failed:Não deu para desativar a tela inicial de fábrica.`;
    case 'enable_failed':
      return $localize`:@@tv-livre.error.enable-failed:Não deu para reativar a tela inicial de fábrica.`;
    case 'uninstall_failed':
      return $localize`:@@tv-livre.error.uninstall-failed:Não deu para desinstalar o TV Livre.`;
    case 'protected_package':
      return $localize`:@@tv-livre.error.protected-package:Este app é protegido e não pode ser alterado.`;
    case 'invalid_package':
      return $localize`:@@tv-livre.error.invalid-package:O nome deste app não é válido.`;
    case 'sleep_failed':
      return $localize`:@@tv-livre.error.sleep-failed:A TV não entrou no Modo Dormir.`;
    case 'unknown_action':
      return $localize`:@@tv-livre.error.unknown-action:O computador que controla a TV precisa de uma atualização para fazer isso.`;
    case 'livre_failed':
      return $localize`:@@tv-livre.error.livre-failed:O TV Livre não respondeu como esperado.`;
    case 'factory_priority':
      return $localize`:@@tv-livre.error.factory-priority:A tela de fábrica continua em primeiro. Ligue Desativar a Tela Inicial de Fábrica e tente de novo.`;
    case 'apk_download':
      return $localize`:@@tv-livre.error.apk-download:Não deu para baixar o arquivo de instalação. Confira a internet.`;
    case 'apk_signer_mismatch':
      return $localize`:@@tv-livre.error.apk-signer-mismatch:O arquivo de instalação não é do UniOver. Nada foi enviado à TV.`;
    case 'apk_older':
      return $localize`:@@tv-livre.error.apk-older:A TV já tem uma versão mais nova do TV Livre.`;
    case 'adb_unauthorized':
      return $localize`:@@tv-livre.error.adb-unauthorized:Apareceu um aviso na tela da TV: marque Sempre permitir neste computador, aceite e tente de novo.`;
    case 'adb_device_changed':
      return $localize`:@@tv-livre.error.adb-device-changed:Outro aparelho respondeu no endereço da TV.`;
    case 'adb_idle':
      return $localize`:@@tv-livre.error.adb-idle:A ligação com a TV estava em descanso. Toque de novo.`;
    case 'adb_identity':
      return $localize`:@@tv-livre.error.adb-identity:Não deu para confirmar qual aparelho da rede é a TV.`;
    case 'adb_unreachable':
    case 'adb_unavailable':
    case 'adb_timeout':
      return $localize`:@@tv-livre.error.adb-unreachable:A TV não respondeu. Ligue a TV e tente de novo.`;
    default:
      return code.startsWith('adb_')
        ? $localize`:@@tv-livre.error.adb-failed:A TV não aceitou o pedido. Tente de novo.`
        : null;
  }
}

/** O código do agente que veio no problema: a extensão `agentError` (a mesma do resto da TV) ou, na falta, o `code`. */
export function livreCodeOf(error: unknown): string | null {
  if (error instanceof HttpErrorResponse && error.error && typeof error.error === 'object') {
    const body = error.error as { agentError?: unknown; code?: unknown };
    for (const candidate of [body.agentError, body.code]) {
      if (typeof candidate === 'string' && candidate.length > 0) return candidate;
    }
  }
  return problemOf(error)?.code ?? null;
}

export interface LivreFailure {
  /** Frase curta, em pt-BR, pronta para a tela. */
  readonly message: string;
  /** O código do agente, quando houve um (a tela não o mostra; serve aos testes e ao registro). */
  readonly code: string | null;
}

/**
 * Traduz a falha de uma chamada do TV Livre. Vale primeiro o que é só do TV Livre (TV sem a capacidade, código do agente,
 * foto grande demais); o resto (sem rede, sessão, permissão, agente desligado, limite de comandos) é o texto da TV.
 */
export function describeLivreFailure(error: unknown): LivreFailure {
  const problem = problemOf(error);
  const code = livreCodeOf(error);
  if (problem?.status === 409 && problem.kind === UNSUPPORTED_PROBLEM) {
    // Only a PC that knows the TV Livre can look at the TV and say that it does not fit; without its word, the PC is too old.
    return code === 'unsupported'
      ? { message: livreCodeMessage(code)!, code }
      : { message: livreCodeMessage('unknown_action')!, code: 'agent_outdated' };
  }
  if (problem?.status === 409 && problem.kind === OWNER_REQUIRED_PROBLEM) {
    return {
      message: $localize`:@@tv-livre.error.owner-required:O TV Livre não está na TV. Peça ao dono para preparar a TV.`,
      code,
    };
  }
  if (problem?.status === 409 && problem.kind === SLEEP_AGENT_UPDATE_REQUIRED_PROBLEM) {
    return {
      message: $localize`:@@tv-livre.error.sleep-agent-update-required:Peça ao dono para atualizar o UniOver no computador que controla a TV para liberar o Modo Dormir para convidados.`,
      code,
    };
  }
  const known = code ? livreCodeMessage(code) : null;
  if (known) return { message: known, code };

  switch (problem?.status) {
    case 400:
      return {
        message: $localize`:@@tv-livre.error.rejected:O pedido não foi aceito. Atualize a tela e tente de novo.`,
        code,
      };
    case 404:
      return {
        message: $localize`:@@tv-livre.error.not-found:Isso não existe mais. Atualize a tela.`,
        code,
      };
    case 409:
      return {
        message: $localize`:@@tv-livre.error.busy:A TV está ocupada com outro pedido. Tente de novo.`,
        code,
      };
    case 413:
      return {
        message: $localize`:@@tv-livre.error.photo-too-big:A foto é grande demais para a TV.`,
        code,
      };
    case 415:
      return {
        message: $localize`:@@tv-livre.error.photo-not-jpeg:Esta foto não está em JPEG.`,
        code,
      };
    case 504:
      // Instalar e voltar ao original levam dezenas de segundos: o tempo esgotar não quer dizer que nada aconteceu.
      return {
        message: $localize`:@@tv-livre.error.slow:A TV demorou a responder e pode ter terminado. Toque em Verificar para conferir.`,
        code,
      };
    default:
      return { message: describeFailure(error).message, code };
  }
}
