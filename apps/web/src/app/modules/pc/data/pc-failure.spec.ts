import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { ApiProblem } from '../../../core/auth/api-problem';
import { pcFailureOf } from './pc-failure';

function http(status: number, error: unknown = null): HttpErrorResponse {
  return new HttpErrorResponse({ status, error, headers: new HttpHeaders() });
}

describe('pcFailureOf', () => {
  it('says there is no connection when the server did not answer', () => {
    expect(pcFailureOf(http(0)).kind).toBe('network');
  });

  it.each([
    [401, 'session'],
    [429, 'rate-limited'],
    [400, 'invalid'],
    [404, 'not-found'],
    [409, 'unavailable'],
    [503, 'offline'],
    [504, 'timeout'],
  ])('maps HTTP %i to %s', (status, kind) => {
    expect(pcFailureOf(http(status)).kind).toBe(kind);
  });

  it('tells a key the agent is too old for apart from a PC that is not available', () => {
    const unsupported = pcFailureOf(
      http(409, { type: 'https://uniover.dev/problems/pc-key-unsupported', title: 'x' }),
    );
    expect(unsupported.kind).toBe('key-unsupported');
    expect(unsupported.message).toBe('Este computador precisa de uma atualização para fazer isso.');
    expect(
      pcFailureOf(http(409, { type: 'https://uniover.dev/problems/pc-unavailable', title: 'x' }))
        .kind,
    ).toBe('unavailable');
  });

  it('only the PC without the control says that no PC has it', () => {
    const none = pcFailureOf(http(409, { type: 'https://uniover.dev/problems/pc-unavailable' }));
    expect(none.message).toBe('Nenhum PC com o controle ligado.');
  });

  it.each([{ type: 'https://uniover.dev/problems/a-kind-of-the-future' }, null])(
    'an unknown kind of 409 gets a general text, never the one of another refusal: %o',
    (body) => {
      const failure = pcFailureOf(http(409, body));
      // `unavailable` makes the store read the PC again, as with any refusal of its state.
      expect(failure.kind).toBe('unavailable');
      expect(failure.message).toBe('Não deu certo. Tente de novo.');
    },
  );

  it('agent_starting says that the PC is starting and to try again', () => {
    const failure = pcFailureOf(http(502, { agentError: 'agent_starting' }));
    expect(failure.kind).toBe('reconnecting');
    expect(failure.message).toBe('O PC está iniciando. Tente de novo em instantes.');
  });

  it('tells the cancel of a countdown that already ended', () => {
    const gone = pcFailureOf(
      http(409, { type: 'https://uniover.dev/problems/pc-power-countdown-gone', title: 'x' }),
    );
    expect(gone.kind).toBe('countdown-gone');
    expect(gone.message).toBe('Essa contagem já terminou. Nada foi cancelado.');
  });

  it('says a shutdown that would force programs closed was not sent, and reads the PC again', () => {
    const refused = pcFailureOf(
      http(409, { type: 'https://uniover.dev/problems/pc-power-forced-close', title: 'x' }),
    );
    // `unavailable` makes the store read the PC again, so the sheet comes back with the warning.
    expect(refused.kind).toBe('unavailable');
    expect(refused.message).toContain('sem pedir para salvar');
  });

  it('only a 409 can be a key the agent is too old for', () => {
    expect(
      pcFailureOf(http(400, { type: 'https://uniover.dev/problems/pc-key-unsupported' })).kind,
    ).toBe('invalid');
  });

  it('tells a PC that is reconnecting apart from one that is offline', () => {
    const reconnecting = pcFailureOf(
      http(503, { type: 'https://uniover.dev/problems/agent-reconnecting', title: 'x' }),
    );
    expect(reconnecting.kind).toBe('reconnecting');
    expect(reconnecting.message).toBe('O PC está reconectando.');
    const offline = pcFailureOf(
      http(503, { type: 'https://uniover.dev/problems/agent-offline', title: 'x' }),
    );
    expect(offline.kind).toBe('offline');
    expect(offline.message).toBe('O PC está desconectado.');
  });

  it('says a connected PC that stopped answering is slow, keeping the reconnecting kind', () => {
    const stalled = pcFailureOf(
      http(503, {
        type: 'https://uniover.dev/problems/agent-reconnecting',
        title: 'x',
        stalled: true,
      }),
    );
    expect(stalled.kind).toBe('reconnecting');
    expect(stalled.message).toBe('O PC está lento e não respondeu.');
  });

  it('only a 503 can be a reconnecting PC', () => {
    expect(
      pcFailureOf(http(502, { type: 'https://uniover.dev/problems/agent-reconnecting' })).kind,
    ).toBe('failed');
  });

  it('tells a missing permission apart from other 403 answers', () => {
    const forbidden = http(403, { type: 'https://uniover.dev/problems/forbidden', title: 'x' });
    expect(pcFailureOf(forbidden).kind).toBe('forbidden');
    expect(
      pcFailureOf(http(403, { type: 'https://uniover.dev/problems/step-up-required' })).kind,
    ).toBe('failed');
  });

  it('a favorite that disappeared from the PC is explained, not shown as a code', () => {
    const failure = pcFailureOf(http(502, { agentError: 'unknown_app' }));
    expect(failure.kind).toBe('failed');
    expect(failure.message).toBe('Esse atalho não existe mais neste PC.');
  });

  it('a permission prompt open on the PC asks to accept it there', () => {
    expect(pcFailureOf(http(502, { agentError: 'accept_on_pc' }))).toEqual({
      kind: 'locked',
      message: 'Aceite no PC',
      acceptOnPc: true,
    });
  });

  it('any other failure from the PC is generic and never shows a code', () => {
    const failure = pcFailureOf(http(502, { agentError: 'failed' }));
    expect(failure.message).toBe('O PC não executou o comando.');
    expect(failure.message).not.toContain('failed');
  });

  it('a PC with hibernation turned off says so and points to suspending', () => {
    const failure = pcFailureOf(http(502, { agentError: 'hibernation_unavailable' }));
    expect(failure.kind).toBe('failed');
    expect(failure.message).toBe('A hibernação está desligada neste PC. Use Suspender.');
  });

  it('tells a locked PC apart from a window that needs administrator rights', () => {
    const locked = pcFailureOf(http(502, { agentError: 'session_locked' }));
    expect(locked.kind).toBe('locked');
    expect(locked.message).toBe(
      'O Windows está pedindo senha ou permissão na tela do PC, ou ele está bloqueado: responda no próprio PC. O controle volta quando a janela fechar.',
    );
    const elevated = pcFailureOf(http(502, { agentError: 'elevated_window' }));
    expect(elevated.kind).toBe('elevated');
    expect(elevated.message).toBe('Há uma janela de administrador na frente.');
  });

  it('another program in front (a remote with a target) has its own kind', () => {
    const failure = pcFailureOf(http(502, { agentError: 'app_not_in_front' }));
    expect(failure.kind).toBe('not-in-front');
    expect(failure.message).toBe('Abra o programa no PC e deixe-o na frente.');
  });

  it('keeps the live keyboard from treating a locked PC as a silent failure', () => {
    expect(pcFailureOf(http(502, { agentError: 'session_locked' })).message).not.toContain(
      'session_locked',
    );
  });

  it('tells a device the owner has not approved yet from one the owner refused, and from a missing permission', () => {
    const pending = pcFailureOf(
      http(403, { type: 'https://uniover.dev/problems/pc-device-pending', title: 'x' }),
    );
    expect(pending.kind).toBe('device-pending');
    // O aviso diz o que apareceu no computador, o que clicar e como fazer a pergunta voltar.
    expect(pending.message).toContain('pergunta aberta no PC');
    expect(pending.message).toContain('Clique em Sim');
    expect(pending.message).toContain('2 minutos');
    expect(pending.message).toContain('Tentar de Novo');
    const denied = pcFailureOf(
      http(403, { type: 'https://uniover.dev/problems/pc-device-denied', title: 'x' }),
    );
    expect(denied.kind).toBe('device-denied');
    expect(denied.message).toContain('respondeu Não');
    expect(denied.message).toContain('uma hora');
    const unknown = pcFailureOf(
      http(403, { type: 'https://uniover.dev/problems/pc-device-unknown', title: 'x' }),
    );
    expect(unknown.kind).toBe('device-unknown');
    expect(
      pcFailureOf(http(403, { type: 'https://uniover.dev/problems/forbidden', title: 'x' })).kind,
    ).toBe('forbidden');
  });

  it('accepts an already-read problem and survives something that is not an HTTP error', () => {
    expect(pcFailureOf(new ApiProblem(503, 'agent-offline', 'x')).kind).toBe('offline');
    expect(pcFailureOf(new ApiProblem(503, 'agent-reconnecting', 'x')).kind).toBe('reconnecting');
    expect(pcFailureOf(new Error('boom')).kind).toBe('unknown');
  });

  it('an error page written on the way is no answer: it says nothing about the PC', () => {
    for (const status of [502, 503]) {
      const page = new HttpErrorResponse({ status, error: '<html>Bad Gateway</html>' });
      expect(pcFailureOf(page).kind).toBe('network');
    }
  });
});
