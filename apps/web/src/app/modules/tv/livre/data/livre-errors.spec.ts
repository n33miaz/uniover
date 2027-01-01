import { HttpErrorResponse } from '@angular/common/http';
import { ApiProblem } from '../../../../core/auth/api-problem';
import {
  LIVRE_AGENT_CODES,
  SLEEP_AGENT_UPDATE_REQUIRED_PROBLEM,
  describeLivreFailure,
  livreCodeMessage,
  livreCodeOf,
} from './livre-errors';

const PROBLEM = 'https://uniover.app/problems/';

function http(status: number, kind = '', extra: Record<string, unknown> = {}) {
  return new HttpErrorResponse({
    status,
    error: { type: kind ? PROBLEM + kind : undefined, title: kind, status, ...extra },
  });
}

describe('livreCodeMessage', () => {
  it('has a short sentence in pt-BR for every code the agent can return', () => {
    expect(livreCodeMessage('launcher_not_running')).toBe('O TV Livre não abriu na TV.');
    for (const code of LIVRE_AGENT_CODES) {
      const message = livreCodeMessage(code);
      expect(message, code).toBeTruthy();
      expect(message!.length, code).toBeLessThanOrEqual(110);
      // Só texto de gente: nunca o código técnico na frase.
      expect(message, code).not.toContain('_');
    }
  });

  it('groups the adb codes by what the person can do', () => {
    expect(livreCodeMessage('adb_unreachable')).toContain('A TV não respondeu');
    expect(livreCodeMessage('adb_timeout')).toBe(livreCodeMessage('adb_unreachable'));
    expect(livreCodeMessage('adb_unauthorized')).toContain('aviso na tela da TV');
    expect(livreCodeMessage('adb_idle')).toContain('estava em descanso');
    expect(livreCodeMessage('adb_unauthorized')).toContain('Sempre permitir neste computador');
    expect(livreCodeMessage('adb_identity')).toContain('qual aparelho da rede é a TV');
    expect(livreCodeMessage('adb_qualquer_outro')).toContain('A TV não aceitou o pedido');
    // Nenhuma sigla técnica chega à tela.
    for (const code of ['adb_unreachable', 'adb_unauthorized', 'adb_idle', 'adb_qualquer_outro']) {
      expect(livreCodeMessage(code)).not.toContain('ADB');
    }
  });

  it('does not know a code that is not one of the agent', () => {
    expect(livreCodeMessage('nada_disso')).toBeNull();
  });
});

describe('livreCodeOf', () => {
  it('reads agentError first, then the code of the problem', () => {
    expect(livreCodeOf(http(502, 'command-failed', { agentError: 'install_failed' }))).toBe(
      'install_failed',
    );
    expect(livreCodeOf(http(502, 'command-failed', { code: 'push_failed' }))).toBe('push_failed');
    expect(
      livreCodeOf(http(502, 'command-failed', { agentError: 'apk_invalid', code: 'outro' })),
    ).toBe('apk_invalid');
    expect(livreCodeOf(http(500))).toBeNull();
    expect(livreCodeOf(new Error('x'))).toBeNull();
  });

  it('reads the code of an ApiProblem that was already parsed', () => {
    expect(livreCodeOf(new ApiProblem(502, 'x', 't', 'verify_failed'))).toBe('verify_failed');
  });
});

describe('describeLivreFailure', () => {
  it('keeps the type the API sends for a guest sleep on an older agent', () => {
    expect(SLEEP_AGENT_UPDATE_REQUIRED_PROBLEM).toBe('tv-livre-sleep-agent-update-required');
  });

  it('pede a atualização do agente para liberar o Modo Dormir a convidados', () => {
    const failure = describeLivreFailure(http(409, SLEEP_AGENT_UPDATE_REQUIRED_PROBLEM));
    expect(failure.message).toContain('Peça ao dono para atualizar o UniOver');
  });

  it('translates the code of the agent', () => {
    const failure = describeLivreFailure(
      http(502, 'command-failed', { agentError: 'install_failed' }),
    );
    expect(failure.message).toBe('A instalação não deu certo.');
    expect(failure.code).toBe('install_failed');
  });

  it.each([{}, { agentError: 'install_failed' }])(
    'tv-livre-unsupported says that the PC needs an update, whatever else came in the body: %o',
    (extra) => {
      const failure = describeLivreFailure(http(409, 'tv-livre-unsupported', extra));
      expect(failure.message).toBe(livreCodeMessage('unknown_action'));
      expect(failure.message).toContain('precisa de uma atualização');
      expect(failure.code).toBe('agent_outdated');
    },
  );

  it('tells the TV apart when the PC itself looked at it and said that it does not fit', () => {
    const failure = describeLivreFailure(
      http(409, 'tv-livre-unsupported', { agentError: 'unsupported' }),
    );
    expect(failure.message).toBe('Esta TV não é compatível com o TV Livre.');
    expect(failure.code).toBe('unsupported');
  });

  it('says that the PC is starting when it refuses for that', () => {
    const failure = describeLivreFailure(
      http(502, 'command-failed', { agentError: 'agent_starting' }),
    );
    expect(failure.message).toBe('O PC está iniciando. Tente de novo em instantes.');
  });

  it('asks a guest to call the owner when sleeping would need to install the launcher', () => {
    const failure = describeLivreFailure(http(409, 'tv-livre-owner-required'));
    expect(failure.message).toBe('O TV Livre não está na TV. Peça ao dono para preparar a TV.');
    expect(failure.message).not.toContain('ocupada');
  });

  it('does not mix up the 404 and 409 of the TV with the ones of the shortcuts', () => {
    expect(describeLivreFailure(http(404, 'not-found')).message).not.toContain('atalho');
    expect(describeLivreFailure(http(409, 'conflict')).message).not.toContain('instalado na TV');
    expect(describeLivreFailure(http(409, 'conflict')).message).toContain('ocupada');
  });

  it('explains a photo that is too big or is not a JPEG', () => {
    expect(describeLivreFailure(http(413, 'payload-too-large')).message).toContain('grande demais');
    expect(describeLivreFailure(http(415, 'unsupported-media-type')).message).toContain('JPEG');
  });

  it('says a timeout may have finished, and points to Verificar', () => {
    const message = describeLivreFailure(http(504, 'agent-timeout')).message;
    expect(message).toContain('pode ter terminado');
    expect(message).toContain('Verificar');
  });

  it('leaves the rest (network, session, permission, agent off) to the texts of the TV', () => {
    expect(describeLivreFailure(http(0)).message).toContain('Sem conexão');
    expect(describeLivreFailure(http(503, 'agent-offline')).message).toContain(
      'O PC está desligado',
    );
    expect(describeLivreFailure(http(403, 'forbidden')).message).toContain('Você não pode');
    expect(describeLivreFailure(new Error('x')).message).toContain('Não foi possível');
  });
});
