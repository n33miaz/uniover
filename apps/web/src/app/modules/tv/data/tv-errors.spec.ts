import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { failureHelpFor } from '../../../shared/ui/help-sheet/failure-help';
import { phoneCommandFailure } from './transport/phone-errors';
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
    expect(failure.message).toBe('O PC está desligado ou sem internet.');
    expect(failure.help).toBe('pc-off');
  });

  it('tells apart 503 agent-not-configured from agent-offline', () => {
    const failure = describeFailure(http(503, 'agent-not-configured'));
    expect(failure.kind).toBe('not-configured');
    expect(failure.message).toBe('Nenhum computador foi configurado para controlar a TV.');
  });

  it('maps 504 to "a TV não respondeu"', () => {
    const failure = describeFailure(http(504, 'agent-timeout'));
    expect(failure.kind).toBe('timeout');
    expect(failure.message).toBe('A TV não respondeu a tempo.');
    expect(failure.help).toBe('timeout');
  });

  it('maps 502 to the message of the agent code', () => {
    const unreachable = http(502, 'command-failed', { agentError: 'TV_UNREACHABLE' });
    expect(describeFailure(unreachable).message).toBe('A TV não respondeu. Veja se está ligada.');
    // O código do agente não vai para a tela: ele não diz nada à pessoa.
    const other = http(502, 'command-failed', { agentError: 'OUTRO_ERRO' });
    expect(describeFailure(other).message).toBe('A TV não fez isso. Tente de novo.');
    expect(describeFailure(other).message).not.toContain('OUTRO_ERRO');
    expect(describeFailure(http(502, 'command-failed')).message).toBe(
      'A TV não fez isso. Tente de novo.',
    );
  });

  it.each([
    ['tv_unreachable', 'A TV não respondeu. Veja se está ligada.', 'tv-off'],
    ['tv_other_network', 'A TV está em outra rede, diferente da do PC.', 'tv-off'],
    ['tv_permission_needed', 'A TV ainda não permitiu este PC.', 'unknown'],
    ['tv_not_paired', 'A TV ainda não permitiu este PC.', 'unknown'],
  ])('tells the cause %s of the agent in one sentence', (agentError, message, help) => {
    const failure = describeFailure(http(502, 'command-failed', { agentError }));
    expect(failure).toMatchObject({ kind: 'command-failed', code: agentError, message, help });
    // Also when turning it off, where other codes have their own texts.
    const off = describeFailure(http(502, 'command-failed', { agentError }), 'power-off');
    expect(off.message).toBe(message);
  });

  it.each(['tv_permission_needed', 'tv_not_paired'])(
    'never tells %s as a matter of network',
    (agentError) => {
      const { help, message } = describeFailure(http(502, 'command-failed', { agentError }));
      const sheet = failureHelpFor(help, message);
      expect(`${sheet.title} ${sheet.message} ${sheet.fix}`).not.toMatch(/rede|wi-fi|internet/i);
    },
  );

  it('gives the codes of the safe power off their own message, and only for that request', () => {
    const unsafe = http(502, 'command-failed', { agentError: 'power_off_unsafe' });
    expect(describeFailure(unsafe, 'power-off').message).toBe('Atualize a TV antes de desligar.');
    const uncertain = http(502, 'command-failed', { agentError: 'uncertain' });
    expect(describeFailure(uncertain, 'power-off').message).toBe('Veja se a TV desligou.');
    const offline = http(502, 'command-failed', { agentError: 'offline' });
    expect(describeFailure(offline, 'power-off').message).toBe(
      'A TV não respondeu. Talvez já esteja desligada.',
    );
    expect(describeFailure(offline, 'power-off').help).toBe('tv-off');
    const failed = http(502, 'command-failed', { agentError: 'failed' });
    expect(describeFailure(failed, 'power-off').message).toBe('Não deu para desligar a TV.');
    // Sem o contexto, são códigos desconhecidos como quaisquer outros.
    expect(describeFailure(uncertain).message).toBe('A TV não fez isso. Tente de novo.');
    expect(describeFailure(offline).message).toBe('A TV não fez isso. Tente de novo.');
  });

  it('a timeout of the safe power off warns that the TV may have turned off', () => {
    const failure = describeFailure(http(504, 'agent-timeout'), 'power-off');
    expect(failure.kind).toBe('timeout');
    expect(failure.message).toBe('O desligamento demorou. Veja se a TV desligou.');
    expect(describeFailure(http(504, 'agent-timeout')).message).toBe('A TV não respondeu a tempo.');
  });

  it('maps the ADB codes of the agent to one clear message', () => {
    for (const code of ['adb_unreachable', 'adb_unavailable', 'adb_timeout']) {
      const failure = describeFailure(http(502, 'command-failed', { agentError: code }));
      expect(failure.kind).toBe('command-failed');
      expect(failure.message).toBe('A TV não respondeu. Veja se está ligada.');
      expect(failure.help).toBe('tv-off');
    }
    const unauthorized = describeFailure(
      http(502, 'command-failed', { agentError: 'adb_unauthorized' }),
    );
    // Falta de permissão não é "comando falhou": a tela abre a folha que pede a permissão.
    expect(unauthorized.kind).toBe('adb-permission');
    expect(unauthorized.message).toBe('A TV ainda não liberou o app.');
    const swapped = describeFailure(
      http(502, 'command-failed', { agentError: 'adb_device_changed' }),
    );
    expect(swapped.kind).toBe('adb-device-changed');
    expect(swapped.message).toBe('Outro aparelho respondeu no lugar da TV.');
    const idle = describeFailure(http(502, 'command-failed', { agentError: 'adb_idle' }));
    expect(idle.message).toBe('A TV estava em descanso. Toque de novo.');
    expect(idle.message).not.toContain('ainda não deu a permissão');
    const identity = describeFailure(http(502, 'command-failed', { agentError: 'adb_identity' }));
    expect(identity.message).toBe('Não deu para achar a TV.');
    expect(identity.message).not.toContain('estava em descanso');
    const missing = describeFailure(
      http(502, 'command-failed', { agentError: 'cleanup_report_missing' }),
    );
    expect(missing.message).toBe('Não deu para confirmar a limpeza. Confira a TV.');
  });

  it('an unsupported command never shows the raw agent code', () => {
    const failure = describeFailure(http(502, 'command-failed', { agentError: 'unsupported' }));
    expect(failure.kind).toBe('command-failed');
    expect(failure.message).toContain('não oferece');
    expect(failure.message).not.toContain('unsupported');
  });

  it('carries the code of the agent, and none when it gave none', () => {
    const code = (agentError?: string) =>
      describeFailure(http(502, 'command-failed', agentError ? { agentError } : {})).code;
    expect(code('text_field_closed')).toBe('text_field_closed');
    expect(code('text_unconfirmed')).toBe('text_unconfirmed');
    expect(code()).toBeUndefined();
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

  it.each(['screen_unsupported', 'handover_unsupported'])(
    'the PC code %s is not blamed on the TV',
    (agentError) => {
      const failure = describeFailure(http(502, 'command-failed', { agentError }));
      expect(failure.message).toBe('A TV não fez isso. Tente de novo.');
    },
  );

  it('an APK signing refusal is not blamed on the TV', () => {
    const failure = describeFailure(
      http(502, 'command-failed', { agentError: 'apk_signature_unsupported' }),
    );
    expect(failure.message).not.toContain('Esta TV não oferece');
  });

  it('a timeout while cleaning admits the TV may have finished', () => {
    const failure = describeFailure(http(504, 'agent-timeout'), 'cleanup');
    expect(failure.kind).toBe('timeout');
    expect(failure.message).toBe('A limpeza demorou. Confira a TV.');
    expect(describeFailure(http(504, 'agent-timeout')).message).toBe('A TV não respondeu a tempo.');
  });

  it('tells a cleanup already running (409) from an app that left the TV (409)', () => {
    const busy = describeFailure(http(409, 'cleanup-in-progress'));
    expect(busy.kind).toBe('cleanup-busy');
    expect(busy.message).toBe('A limpeza já está em andamento.');
    expect(describeFailure(http(409, 'shortcut-disabled')).kind).toBe('shortcut-disabled');
  });

  it('says a TV that does not open the screen (409) is not a missing app', () => {
    const failure = describeFailure(http(409, 'settings-unsupported'));
    expect(failure.kind).toBe('unsupported');
    expect(failure.message).toBe('Esta TV não abre essa tela pelo app.');
  });

  it('says a schedule that changed (409) is not a missing app', () => {
    const failure = describeFailure(http(409, 'power-schedule-changed'));
    expect(failure.kind).toBe('schedule-changed');
    expect(failure.message).toBe('O agendamento mudou. Confira e tente de novo.');
  });

  it.each([['a-kind-of-the-future'], ['']])(
    'an unknown kind of 409 ("%s") gets a general text, never the one of another refusal',
    (kind) => {
      const failure = describeFailure(http(409, kind));
      expect(failure.kind).toBe('refused');
      expect(failure.message).toBe('Não deu certo.');
      expect(failure.help).toBe('unknown');
    },
  );

  it.each(['adb-rebind-unsupported', 'inputs-unsupported'])(
    'the 409 %s says that the PC needs an update and never blames the TV',
    (kind) => {
      const failure = describeFailure(http(409, kind));
      expect(failure.kind).toBe('agent-outdated');
      expect(failure.message).toBe('Este computador precisa de uma atualização para fazer isso.');
      expect(failure.message).not.toContain('TV');
    },
  );

  it.each([undefined, 'power-off', 'cleanup'] as const)(
    'agent_starting says that the PC is starting and to try again (context: %s)',
    (context) => {
      const failure = describeFailure(
        http(502, 'command-failed', { agentError: 'agent_starting' }),
        context,
      );
      // The PC refused it before the TV: it is not a failure that the permission of the TV explains.
      expect(failure.kind).toBe('agent-reconnecting');
      expect(failure.message).toBe('O PC está iniciando. Tente de novo em instantes.');
      expect(failure.help).toBe('timeout');
      expect(failure.code).toBe('agent_starting');
    },
  );

  it('maps 429 to one short text, keeping the Retry-After seconds for the wait', () => {
    const withWait = describeFailure(http(429, 'rate-limited', {}, { 'Retry-After': '7' }));
    expect(withWait.kind).toBe('rate-limited');
    // O número não entra no texto do aviso: ele só decide por quanto tempo a tela espera.
    expect(withWait.message).toBe('Toques demais. Espere um pouco.');
    expect(withWait.message).not.toContain('7');
    expect(withWait.retryAfterSeconds).toBe(7);
    const without = describeFailure(http(429, 'rate-limited'));
    expect(without.message).toBe('Toques demais. Espere um pouco.');
    expect(without.retryAfterSeconds).toBeNull();
  });

  it('says plainly that the account lacks the permission (403), not that the TV failed', () => {
    const failure = describeFailure(http(403, 'forbidden'));
    expect(failure.kind).toBe('forbidden');
    expect(failure.message).toBe('Você não pode fazer isso.');
    expect(failure.help).toBe('forbidden');
  });

  it('maps the remaining statuses', () => {
    expect(describeFailure(http(400, 'validation-failed')).kind).toBe('invalid');
    expect(describeFailure(http(401)).kind).toBe('session');
    expect(describeFailure(http(401)).help).toBe('session');
    expect(describeFailure(http(404, 'not-found')).kind).toBe('not-found');
    expect(describeFailure(http(409, 'shortcut-disabled')).kind).toBe('shortcut-disabled');
    expect(describeFailure(http(500, 'internal-error')).kind).toBe('unknown');
  });

  it('maps a call without answer to a network failure', () => {
    const failure = describeFailure(new HttpErrorResponse({ status: 0 }));
    expect(failure.kind).toBe('network');
    expect(failure.help).toBe('network');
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
    expect(failure.message).toBe('O PC está reconectando.');
    expect(failure.help).toBe('timeout');
  });

  it('says a connected PC that stopped answering is slow, without marking it off', () => {
    const failure = describeFailure(
      http(503, 'agent-offline', { reconnecting: true, stalled: true }),
    );
    expect(failure.kind).toBe('agent-reconnecting');
    expect(failure.message).toBe('O PC não respondeu.');
    expect(failure.help).toBe('timeout');
  });
});

describe('describeFailure and the cause shown on the help sheet', () => {
  it.each([
    ['PC reconnecting', http(503, 'agent-offline', { reconnecting: true }), 'timeout'],
    ['PC stalled', http(503, 'agent-offline', { stalled: true }), 'timeout'],
    ['too many commands', http(429, 'rate-limited'), 'rate-limited'],
    ['PC offline', http(503, 'agent-offline'), 'pc-off'],
    ['no network', new HttpErrorResponse({ status: 0 }), 'network'],
  ])(
    '%s picks the matching cause, never "PC Desligado" for a PC that is only slow',
    (_n, error, help) => {
      expect(describeFailure(error).help).toBe(help);
    },
  );

  it('keeps the next step in the messages that tell the person what to tap', () => {
    const missing = describeFailure(
      http(502, 'command-failed', { agentError: 'cleanup_report_missing' }),
    );
    expect(missing.message).toContain('Confira a TV.');
  });
});

describe('describeFailure while the server comes back', () => {
  const PAGE = '<html>Bad Gateway</html>';
  const URL = '/api/v1/tv/keys';
  const onLine = (value: boolean) => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(value);

  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['502 of the proxy', new HttpErrorResponse({ status: 502, error: PAGE })],
    ['503 of the proxy', new HttpErrorResponse({ status: 503, error: PAGE })],
    ['504 of the proxy', new HttpErrorResponse({ status: 504, error: PAGE })],
    ['502 without a body', new HttpErrorResponse({ status: 502, error: null, url: URL })],
    ['503 of a server that is still starting', http(503, 'tv-access-not-ready')],
    ['503 without a kind', http(503)],
  ])('a %s with the phone online is the server, not the internet', (_name, error) => {
    onLine(true);
    const failure = describeFailure(error);
    // The same kind as no answer: the state is asked again, and the text goes on waiting.
    expect(failure.kind).toBe('network');
    expect(failure.message).toBe('O UniOver está iniciando. Tente de novo em instantes.');
    const sheet = failureHelpFor(failure.help, failure.message);
    expect(`${sheet.title} ${sheet.message} ${sheet.fix}`).not.toMatch(/internet/i);
  });

  it.each([
    ['502 with the phone offline', new HttpErrorResponse({ status: 502, error: PAGE }), false],
    ['no answer with the phone offline', new HttpErrorResponse({ status: 0 }), false],
    ['no answer with the phone online', new HttpErrorResponse({ status: 0 }), true],
  ])('%s keeps the text about the network', (_name, error, online) => {
    onLine(online);
    const failure = describeFailure(error);
    expect(failure.kind).toBe('network');
    expect(failure.message).toBe('Sem conexão com o servidor.');
    expect(failureHelpFor(failure.help).title).toBe('Sem Internet');
  });

  it('what the API or the phone itself says keeps its own text', () => {
    onLine(true);
    expect(describeFailure(http(502, 'command-failed')).kind).toBe('command-failed');
    expect(describeFailure(http(504, 'agent-timeout')).kind).toBe('timeout');
    expect(describeFailure(http(503, 'agent-offline')).kind).toBe('agent-offline');
    expect(describeFailure(phoneCommandFailure('uncertain')).kind).toBe('timeout');
  });
});
