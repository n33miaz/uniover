import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { ApiProblem, networkProblem } from '../../../core/auth/api-problem';
import { prelogonErrorText, prelogonFailedText, prelogonRefusalText } from './prelogon.page-texts';

describe('prelogonFailedText', () => {
  it('returns the fallback for a failed connection', () => {
    expect(prelogonFailedText()).toBe('Não foi possível abrir a tela de entrada. Tente de novo.');
  });
});

describe('prelogonRefusalText', () => {
  it.each([
    ['busy', 'Já há uma conexão em andamento neste PC.'],
    ['not_ready', 'O PC saiu da tela de entrada.'],
    ['proof', 'O PC não aceitou a confirmação. Tente de novo.'],
  ] as const)('explains refusal reason %s', (reason, message) => {
    expect(prelogonRefusalText(reason)).toBe(message);
  });

  it('falls back for unknown and malformed refusal reasons', () => {
    for (const reason of [null, undefined, '', 'other', 1, {}]) {
      expect(prelogonRefusalText(reason as never)).toBe(prelogonFailedText());
    }
  });
});

describe('prelogonErrorText', () => {
  it('gives the fallback for no problem, unrelated errors and unknown kinds', () => {
    expect(prelogonErrorText(null)).toBe(prelogonFailedText());
    expect(prelogonErrorText(undefined)).toBe(prelogonFailedText());
    expect(prelogonErrorText(new Error('x'))).toBe(prelogonFailedText());
    expect(prelogonErrorText(new ApiProblem(500, 'unknown', 'x'))).toBe(prelogonFailedText());
  });

  it('prioritizes network failures, including status zero', () => {
    expect(prelogonErrorText(networkProblem())).toContain('Sem resposta');
    expect(prelogonErrorText(new HttpErrorResponse({ status: 0 }))).toContain('Sem resposta');
  });

  it('recognizes step-up failures and all plain 403 responses', () => {
    expect(
      prelogonErrorText(new ApiProblem(403, 'step-up-required', 'x', 'step_up_required')),
    ).toContain('A confirmação não valeu');
    expect(prelogonErrorText(new ApiProblem(403, 'step-up-failed', 'x'))).toContain(
      'A confirmação não valeu',
    );
    expect(prelogonErrorText(new ApiProblem(403, 'forbidden', 'x'))).toContain(
      'A confirmação não valeu',
    );
  });

  it('handles 404 before kind-specific 409 problems', () => {
    expect(prelogonErrorText(new ApiProblem(404, 'prelogon-busy', 'x'))).toContain(
      'Este PC não aceita',
    );
  });

  it.each([
    ['prelogon-busy', 'Já há uma conexão em andamento neste PC.'],
    ['prelogon-not-ready', 'O PC saiu da tela de entrada.'],
    ['prelogon-session-gone', 'A conexão terminou antes da confirmação. Abra de novo.'],
  ])('maps the %s problem kind', (kind, message) => {
    expect(prelogonErrorText(new ApiProblem(409, kind, 'x'))).toBe(message);
  });

  it('explains offline 503 responses', () => {
    expect(prelogonErrorText(new ApiProblem(503, 'agent-offline', 'x'))).toContain(
      'O PC está sem sinal',
    );
  });

  it('uses Retry-After when present and the one-minute default otherwise', () => {
    expect(
      prelogonErrorText(
        new HttpErrorResponse({
          status: 429,
          headers: new HttpHeaders({ 'Retry-After': '30' }),
          error: { type: 'https://uniover.app/problems/rate-limited' },
        }),
      ),
    ).toContain('Espere 30 segundos');

    expect(prelogonErrorText(new ApiProblem(429, 'rate-limited', 'x'))).toContain(
      'Espere 1 minuto',
    );
  });

  it('clamps wait boundaries to readable durations', () => {
    expect(prelogonErrorText(new ApiProblem(429, 'rate-limited', 'x', null, null, 0))).toContain(
      'Espere 1 segundo',
    );
    expect(prelogonErrorText(new ApiProblem(429, 'rate-limited', 'x', null, null, 59))).toContain(
      'Espere 59 segundos',
    );
    expect(prelogonErrorText(new ApiProblem(429, 'rate-limited', 'x', null, null, 60))).toContain(
      'Espere 1 minuto',
    );
    expect(prelogonErrorText(new ApiProblem(429, 'rate-limited', 'x', null, null, 3600))).toContain(
      'Espere 1 hora',
    );
  });

  it('falls back for malformed API problems and status bodies', () => {
    expect(prelogonErrorText({ status: 429 })).toBe(prelogonFailedText());
    expect(
      prelogonErrorText(
        new HttpErrorResponse({
          status: 500,
          error: { type: 123, title: null },
        }),
      ),
    ).toBe(prelogonFailedText());
  });
});
