import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { describeFailure } from './tv-errors';

const PROBLEM = 'https://uniover.app/problems/';

function http(
  status: number,
  kind = '',
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  return new HttpErrorResponse({
    status,
    headers: new HttpHeaders(headers),
    error: { type: kind ? PROBLEM + kind : undefined, title: kind, status, ...extra },
  });
}

describe('describeFailure', () => {
  it('maps 503 agent-offline to "computador desligado"', () => {
    const failure = describeFailure(http(503, 'agent-offline'));
    expect(failure.kind).toBe('agent-offline');
    expect(failure.message).toContain('computador que controla a TV está desligado');
  });

  it('tells apart 503 agent-not-configured from agent-offline', () => {
    const failure = describeFailure(http(503, 'agent-not-configured'));
    expect(failure.kind).toBe('not-configured');
    expect(failure.message).toContain('Nenhum computador foi configurado');
  });

  it('maps 504 to "a TV não respondeu"', () => {
    const failure = describeFailure(http(504, 'agent-timeout'));
    expect(failure.kind).toBe('timeout');
    expect(failure.message).toContain('A TV não respondeu a tempo');
  });

  it('maps 502 to the message of the agent code', () => {
    const unreachable = http(502, 'command-failed', { agentError: 'TV_UNREACHABLE' });
    expect(describeFailure(unreachable).message).toContain('A TV não respondeu ao controle');
    const other = http(502, 'command-failed', { agentError: 'OUTRO_ERRO' });
    expect(describeFailure(other).message).toContain('OUTRO_ERRO');
    expect(describeFailure(http(502, 'command-failed')).message).toBe(
      'A TV não executou o comando.',
    );
  });

  it('gives the codes of the safe power off their own message, and only for that request', () => {
    const unsafe = http(502, 'command-failed', { agentError: 'power_off_unsafe' });
    expect(describeFailure(unsafe, 'power-off').message).toBe(
      'O computador que controla a TV não consegue mais desligar com confirmação. Nada foi enviado. Atualize a TV no app antes de tentar de novo.',
    );
    const uncertain = http(502, 'command-failed', { agentError: 'uncertain' });
    expect(describeFailure(uncertain, 'power-off').message).toBe(
      'Não deu para confirmar se a TV desligou, e a tecla não foi repetida. Olhe a TV antes de tentar de novo.',
    );
    const offline = http(502, 'command-failed', { agentError: 'offline' });
    expect(describeFailure(offline, 'power-off').message).toBe(
      'A TV não respondeu ao controle e nada foi enviado. Ela pode já estar desligada.',
    );
    const failed = http(502, 'command-failed', { agentError: 'failed' });
    expect(describeFailure(failed, 'power-off').message).toBe(
      'Não deu para desligar a TV. Olhe a TV antes de tentar de novo.',
    );
    // Sem o contexto, são códigos desconhecidos como quaisquer outros.
    expect(describeFailure(uncertain).message).toContain('(código uncertain)');
    expect(describeFailure(offline).message).toContain('(código offline)');
  });

  it('a timeout of the safe power off warns that the TV may have turned off', () => {
    const failure = describeFailure(http(504, 'agent-timeout'), 'power-off');
    expect(failure.kind).toBe('timeout');
    expect(failure.message).toContain('a TV pode ter desligado');
    expect(describeFailure(http(504, 'agent-timeout')).message).toBe(
      'A TV não respondeu a tempo. Tente de novo.',
    );
  });

  it('maps the ADB codes of the agent to one clear message', () => {
    for (const code of ['adb_unreachable', 'adb_unavailable', 'adb_timeout']) {
      const failure = describeFailure(http(502, 'command-failed', { agentError: code }));
      expect(failure.kind).toBe('command-failed');
      expect(failure.message).toBe('A TV não respondeu. Veja se ela está ligada e tente de novo.');
    }
    const unauthorized = describeFailure(
      http(502, 'command-failed', { agentError: 'adb_unauthorized' }),
    );
    // Falta de permissão não é "comando falhou": a tela abre a folha que pede a permissão.
    expect(unauthorized.kind).toBe('adb-permission');
    expect(unauthorized.message).toBe(
      'A TV ainda não liberou o UniOver. Toque em Atualizar lista.',
    );
    const swapped = describeFailure(
      http(502, 'command-failed', { agentError: 'adb_device_changed' }),
    );
    expect(swapped.kind).toBe('adb-device-changed');
    expect(swapped.message).toBe('Outro aparelho respondeu no endereço da TV.');
    const idle = describeFailure(http(502, 'command-failed', { agentError: 'adb_idle' }));
    expect(idle.message).toContain('estava em descanso');
    expect(idle.message).not.toContain('ainda não deu a permissão');
    const identity = describeFailure(http(502, 'command-failed', { agentError: 'adb_identity' }));
    expect(identity.message).toContain('qual aparelho da rede é a TV');
    expect(identity.message).not.toContain('estava em descanso');
    const missing = describeFailure(
      http(502, 'command-failed', { agentError: 'cleanup_report_missing' }),
    );
    expect(missing.message).toContain('não deu para confirmar o que foi limpo');
  });

  it('an unsupported command never shows the raw agent code', () => {
    const failure = describeFailure(http(502, 'command-failed', { agentError: 'unsupported' }));
    expect(failure.kind).toBe('command-failed');
    expect(failure.message).toContain('não oferece');
    expect(failure.message).not.toContain('unsupported');
  });

  it('a typing key the TV refuses is explained without the agent code', () => {
    const failure = describeFailure(
      http(502, 'command-failed', { agentError: 'text_key_unsupported' }),
    );
    expect(failure.kind).toBe('command-failed');
    expect(failure.message).toContain('não aceita essa tecla');
    expect(failure.message).not.toContain('código');
    expect(failure.message).not.toContain('unsupported');
  });

  it('any other unsupported refusal is plain text, never the code', () => {
    const failure = describeFailure(
      http(502, 'command-failed', { agentError: 'screen_unsupported' }),
    );
    expect(failure.message).toContain('não oferece');
    expect(failure.message).not.toContain('unsupported');
  });

  it('an APK signing refusal is not blamed on the TV', () => {
    const failure = describeFailure(
      http(502, 'command-failed', { agentError: 'apk_signature_unsupported' }),
    );
    expect(failure.message).not.toContain('Esta TV não oferece');
  });

  it('a timeout while cleaning admits the TV may have finished', () => {
    const failure = describeFailure(http(504, 'agent-timeout'), 'cleanup');
    expect(failure.kind).toBe('timeout');
    expect(failure.message).toContain('a TV pode ter terminado');
    expect(describeFailure(http(504, 'agent-timeout')).message).toBe(
      'A TV não respondeu a tempo. Tente de novo.',
    );
  });

  it('tells a cleanup already running (409) from an app that left the TV (409)', () => {
    const busy = describeFailure(http(409, 'cleanup-in-progress'));
    expect(busy.kind).toBe('cleanup-busy');
    expect(busy.message).toBe('Já há uma limpeza da TV em andamento. Aguarde ela terminar.');
    expect(describeFailure(http(409, 'shortcut-disabled')).kind).toBe('shortcut-disabled');
  });

  it('says a TV that does not open the screen (409) is not a missing app', () => {
    const failure = describeFailure(http(409, 'settings-unsupported'));
    expect(failure.kind).toBe('unsupported');
    expect(failure.message).toBe('Esta TV não abre essa tela pelo app.');
  });

  it('maps 429 with the Retry-After seconds, or without them', () => {
    const withWait = describeFailure(http(429, 'rate-limited', {}, { 'Retry-After': '7' }));
    expect(withWait.kind).toBe('rate-limited');
    expect(withWait.message).toBe('Comandos demais em pouco tempo. Aguarde 7 s.');
    expect(withWait.retryAfterSeconds).toBe(7);
    const without = describeFailure(http(429, 'rate-limited'));
    expect(without.message).toBe('Comandos demais em pouco tempo. Aguarde um pouco.');
    expect(without.retryAfterSeconds).toBeNull();
  });

  it('says plainly that the account lacks the permission (403), not that the TV failed', () => {
    const failure = describeFailure(http(403, 'forbidden'));
    expect(failure.kind).toBe('forbidden');
    expect(failure.message).toBe('Você não tem permissão para fazer isso na TV.');
  });

  it('maps the remaining statuses', () => {
    expect(describeFailure(http(400, 'validation-failed')).kind).toBe('invalid');
    expect(describeFailure(http(401)).kind).toBe('session');
    expect(describeFailure(http(404, 'not-found')).kind).toBe('not-found');
    expect(describeFailure(http(409, 'shortcut-disabled')).kind).toBe('shortcut-disabled');
    expect(describeFailure(http(500, 'internal-error')).kind).toBe('unknown');
  });

  it('maps a call without answer to a network failure', () => {
    const failure = describeFailure(new HttpErrorResponse({ status: 0 }));
    expect(failure.kind).toBe('network');
  });

  it('never throws on what is not an HTTP error', () => {
    expect(describeFailure(new Error('x')).kind).toBe('unknown');
    expect(describeFailure(undefined).kind).toBe('unknown');
  });
});

describe('describeFailure while the PC is reconnecting', () => {
  it('says the PC is reconnecting instead of claiming it is off', () => {
    const failure = describeFailure(http(503, 'agent-offline', { reconnecting: true }));
    expect(failure.kind).toBe('agent-reconnecting');
    expect(failure.message).toBe('Reconectando ao PC… Tente de novo em instantes.');
  });

  it('says a connected PC that stopped answering is slow, without marking it off', () => {
    const failure = describeFailure(
      http(503, 'agent-offline', { reconnecting: true, stalled: true }),
    );
    expect(failure.kind).toBe('agent-reconnecting');
    expect(failure.message).toBe(
      'O PC que controla a TV está lento e não respondeu. Tente de novo em instantes.',
    );
  });
});
